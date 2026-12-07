import { GLOSSARY_NAME_CATEGORIES, isGlossaryName } from '../domain/glossary-entry';
import { inArray, and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import { getDb } from '@/lib/db/client';
import { episodes, novelGlossaryEntries, translations } from '@/lib/db/schema';
import { extractRubyReadingsFromHtml } from '@/modules/source/domain/ruby-normalizer';
import type { JobExecutionGuard } from '@/modules/jobs/application/job-queue';
import {
  collectGlossaryEvidence,
  glossaryKey,
  glossaryReviewContext,
  mentionsExternalTitle,
  mergeGlossaryEvidence,
} from '../domain/glossary-evidence';
import type { GlossarySourceEvidence } from '../domain/glossary-entry';
import {
  glossaryOfficialTitleLookupAvailable,
  glossaryReviewModelName,
  glossaryReviewAvailable,
  reviewGlossaryCandidates,
  verifyOfficialGlossaryTitle,
  type GlossaryReviewModel,
  type GlossaryVerdict,
} from '../infra/glossary-review-client';
import { appendSuggestionEvidence } from './glossary-entries';
import { lockGlossaryMutationAndAssertNoActiveSession } from './glossary-session-guard';
import { GLOSSARY_WEB_LOOKUP_LIMIT } from './review-glossary-suggestions';
import { isTrivialGlossaryPair } from './validate-terms';

export interface RegenerateGlossaryPayload {
  novelId: string;
  entryId?: string;
  model: GlossaryReviewModel;
  ownerUserId: string;
}

type Entry = typeof novelGlossaryEntries.$inferSelect;
type Review = NonNullable<GlossarySourceEvidence['review']>;
const BATCH_SIZE = 10;

async function recoverLocalEvidence(entry: Entry) {
  const rows = await getDb()
    .select({
      episodeId: episodes.id,
      episodeNumber: episodes.episodeNumber,
      sourceChecksum: episodes.rawHtmlChecksum,
      sourceText: episodes.normalizedTextJa,
      rawTextJa: episodes.rawTextJa,
      translatedText: translations.translatedText,
      translationId: translations.id,
      translationChecksum: translations.sourceChecksum,
    })
    .from(episodes)
    .leftJoin(
      translations,
      and(
        eq(translations.episodeId, episodes.id),
        eq(translations.isCanonical, true),
        eq(translations.targetLanguage, 'ko'),
        eq(translations.status, 'available')
      )
    )
    .where(
      and(
        eq(episodes.novelId, entry.novelId),
        isNull(episodes.orphanedAt),
        sql`strpos(${episodes.normalizedTextJa}, ${entry.termJa.trim()}) > 0`
      )
    )
    .orderBy(
      desc(sql`case when ${translations.id} = ${entry.provenanceTranslationId}::uuid then 2
        when ${episodes.episodeNumber} = ${entry.sourceEpisodeNumber}::integer then 1 else 0 end`),
      asc(episodes.episodeNumber)
    )
    .limit(3);
  return collectGlossaryEvidence(
    entry,
    rows.flatMap((row) =>
      row.sourceText
        ? [
            {
              ...row,
              sourceText: row.sourceText,
              translationId: row.translationId ?? undefined,
              authorReadings: new Map(
                extractRubyReadingsFromHtml(row.rawTextJa, 50).map(({ base, reading }) => [
                  base,
                  reading,
                ])
              ),
            },
          ]
        : []
    )
  );
}

function duplicateSuggestions(entries: Entry[]) {
  const first = new Set<string>();
  const duplicates = new Set<string>();
  const ranked = [...entries].sort(
    (a, b) => Number(b.status === 'confirmed') - Number(a.status === 'confirmed')
  );
  for (const row of ranked) {
    if (row.status === 'rejected') continue;
    const key = glossaryKey(row.termJa) + '\0' + glossaryKey(row.termKo);
    if (first.has(key) && row.status === 'suggested') duplicates.add(row.id);
    first.add(key);
  }
  return duplicates;
}

export async function regenerateGlossary(
  payload: RegenerateGlossaryPayload,
  runId: string,
  onProgress?: (progress: { processed: number; total: number }) => Promise<void>,
  guard?: JobExecutionGuard
) {
  if (!glossaryReviewAvailable(payload.model))
    throw new Error('Selected glossary review model is unavailable');
  const modelName = glossaryReviewModelName(payload.model);
  const db = getDb();
  const entries = await db
    .select()
    .from(novelGlossaryEntries)
    .where(
      and(
        eq(novelGlossaryEntries.novelId, payload.novelId),
        inArray(novelGlossaryEntries.category, GLOSSARY_NAME_CATEGORIES)
      )
    )
    .orderBy(asc(novelGlossaryEntries.createdAt), asc(novelGlossaryEntries.id));
  const duplicates = duplicateSuggestions(entries);
  const selected = entries
    .filter(isGlossaryName)
    .filter((row) =>
      payload.entryId
        ? row.id === payload.entryId
        : row.status === 'suggested' || row.sourceEvidence?.review?.runId === runId
    );
  const results = {
    modelName,
    processed: 0,
    total: selected.length,
    proposed: 0,
    excluded: 0,
    missingEvidence: 0,
    stale: 0,
  };
  const previousSearches = selected.filter(
    (row) => row.sourceEvidence?.review?.runId === runId && row.sourceEvidence.review.source
  ).length;
  let searches = previousSearches;
  function count(review: Review, evidence: GlossarySourceEvidence, status: Entry['status']) {
    results.processed += 1;
    if (!evidence.occurrences.length) results.missingEvidence += 1;
    if (review.proposed) results.proposed += 1;
    if ((review.decision === 'duplicate' || review.decision === 'trivial') && status === 'rejected')
      results.excluded += 1;
  }

  for (let offset = 0; offset < selected.length; offset += BATCH_SIZE) {
    const batch = [];
    for (const row of selected.slice(offset, offset + BATCH_SIZE)) {
      const existing = row.sourceEvidence;
      if (existing?.review?.runId === runId) {
        count(existing.review, existing, row.status);
        continue;
      }
      await guard?.assertLease();
      const evidence = existing?.occurrences.length ? existing : await recoverLocalEvidence(row);
      const obvious: Review['decision'] | undefined = duplicates.has(row.id)
        ? 'duplicate'
        : isTrivialGlossaryPair(row) && !evidence.occurrences.some((occurrence) => occurrence.ruby)
          ? 'trivial'
          : undefined;
      batch.push({ id: batch.length, row, evidence, obvious });
    }
    const candidates = batch.filter((item) => !item.obvious && item.evidence.occurrences.length);
    let verdicts = new Map<number, GlossaryVerdict>();
    if (candidates.length) {
      await guard?.assertLease();
      verdicts = await reviewGlossaryCandidates(
        'regenerate',
        candidates.map(({ id, row, evidence }) => ({
          id,
          termJa: row.termJa,
          termKo: row.termKo,
          category: row.category,
          reading: row.reading,
          occurrences: glossaryReviewContext(evidence),
        })),
        payload.model
      );
      await guard?.assertLease();
    }

    const changes: {
      row: Entry;
      evidence: GlossarySourceEvidence;
      review: Review;
      alternate?: string;
    }[] = [];
    for (const { id, row, evidence, obvious } of batch) {
      const verdict = verdicts.get(id);
      let source = evidence.review?.source;
      let searchAttempted = false;
      if (
        verdict?.decision === 'external_title' &&
        !source &&
        mentionsExternalTitle(row.termJa, evidence) &&
        searches < GLOSSARY_WEB_LOOKUP_LIMIT &&
        glossaryOfficialTitleLookupAvailable()
      ) {
        searches += 1;
        searchAttempted = true;
        await guard?.assertLease();
        source = await verifyOfficialGlossaryTitle(row.termJa).catch(() => undefined);
        await guard?.assertLease();
      }
      const candidate =
        source?.termKo ?? (verdict?.decision === 'keep' ? verdict.termKo : undefined);
      const alternate =
        candidate &&
        /\p{Script=Hangul}/u.test(candidate) &&
        !/[\r\n]/u.test(candidate) &&
        glossaryKey(candidate) !== glossaryKey(row.termKo)
          ? candidate
          : undefined;
      const trivial =
        verdict?.decision === 'trivial' && !evidence.occurrences.some((item) => item.ruby);
      const review: Review = {
        runId,
        modelName,
        decision:
          obvious ??
          (trivial ? 'trivial' : verdict?.decision === 'keep' || source ? 'keep' : 'needs_review'),
        reason: verdict?.reason,
        source,
        proposed: Boolean(alternate),
        searchAttempted: searchAttempted || undefined,
      };
      changes.push({ row, evidence, review, alternate });
    }
    if (!changes.length) continue;

    await db.transaction(async (tx) => {
      await lockGlossaryMutationAndAssertNoActiveSession(tx, payload.novelId);
      await guard?.assertLease(tx);
      for (const { row, evidence, review, alternate } of changes) {
        const [current] = await tx
          .select()
          .from(novelGlossaryEntries)
          .where(
            and(
              eq(novelGlossaryEntries.id, row.id),
              eq(novelGlossaryEntries.novelId, payload.novelId)
            )
          )
          .limit(1);
        if (
          !current ||
          current.updatedAt.getTime() !== row.updatedAt.getTime() ||
          current.termJa !== row.termJa ||
          current.termKo !== row.termKo ||
          current.status !== row.status
        ) {
          results.processed += 1;
          results.stale += 1;
          continue;
        }
        const status =
          current.status === 'suggested' &&
          (review.decision === 'trivial' || review.decision === 'duplicate')
            ? 'rejected'
            : current.status;
        const sourceEvidence = mergeGlossaryEvidence(current.sourceEvidence, {
          ...evidence,
          review,
        })!;
        const history = alternate
          ? appendSuggestionEvidence(current.suggestionHistory, {
              termKo: alternate,
              reading: current.reading,
              notes: review.reason ?? null,
              sourceEpisodeNumber: evidence.occurrences[0]?.episodeNumber ?? null,
              provenanceTranslationId: evidence.occurrences[0]?.translationId ?? null,
              confidence: null,
              modelName,
              source: review.source,
            })
          : current.suggestionHistory;
        await tx
          .update(novelGlossaryEntries)
          .set({
            sourceEvidence,
            suggestionHistory: history,
            status,
            updatedAt: new Date(),
          })
          .where(eq(novelGlossaryEntries.id, row.id));
        count(review, sourceEvidence, status);
      }
    });
    await onProgress?.({ processed: results.processed, total: results.total });
  }
  return results;
}
