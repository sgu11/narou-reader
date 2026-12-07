import { createHash } from 'node:crypto';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { getDb, type DatabaseTransaction } from '@/lib/db/client';
import { episodes, novelGlossaries, translations } from '@/lib/db/schema';
import { withNovelWork } from '@/modules/jobs/application/novel-work-transaction';
import { hasMatchingLineStructure, normalizeNewlines } from '../domain/line-structure';
import { inspectResidue, residueFragments, retainsVerifiedQuotes } from '../domain/script-residue';
import { lockGlossaryMutationAndAssertNoActiveSession } from './glossary-session-guard';
import { updateGlossaryEntry } from './glossary-entries';
import { updateStyleGuideInTransaction } from './generate-glossary';
import { loadConfirmedGlossaryTerms } from './load-translation-context';
import { selectedKoreanEditionId } from './quality-warning-sql';
import { validateTranslation, type QualityWarning } from './quality-validation';
import { publishEditedEditions, type EditedEdition } from './publish-edited-editions';

const lineText = z
  .string()
  .min(1)
  .refine((text) => text.trim() && !/[\r\n\u0000]/u.test(text));
const patchSchema = z.strictObject({
  section: z.enum(['body', 'preface', 'afterword']),
  line: z.number().int().positive(),
  source: lineText,
  before: lineText,
  after: lineText,
});
export const reviewedRepairSchema = z.strictObject({
  novelId: z.uuid(),
  episodes: z
    .array(
      z.strictObject({
        episodeId: z.uuid(),
        editionId: z.uuid(),
        sourceChecksum: z.string().min(1),
        patches: z.array(patchSchema).min(1),
      })
    )
    .min(1),
  glossary: z
    .strictObject({
      expectedVersion: z.number().int().positive(),
      spellings: z.array(z.strictObject({ entryId: z.uuid(), before: lineText, after: lineText })),
      styleGuide: z.string().max(50_000).optional(),
    })
    .optional(),
});
type ReviewedRepair = z.infer<typeof reviewedRepairSchema>;
type LinePatch = z.infer<typeof patchSchema>;

export class ReviewedRepairError extends Error {}

function requireUnique(values: readonly string[], label: string) {
  if (new Set(values).size !== values.length)
    throw new ReviewedRepairError('Duplicate ' + label + ' in repair manifest.');
}

function patchSection(source: string | null, draft: string | null, patches: LinePatch[]) {
  if (!source || !draft || !hasMatchingLineStructure(source, draft))
    throw new ReviewedRepairError('Source and draft section layouts must align.');
  requireUnique(
    patches.map(({ line }) => String(line)),
    'line'
  );
  const sourceLines = normalizeNewlines(source).split('\n');
  const draftParts = draft.split(/(\r\n|\r|\n)/u);
  for (const { line, source: expectedSource, before, after } of patches) {
    const index = (line - 1) * 2;
    if (sourceLines[line - 1] !== expectedSource || draftParts[index] !== before)
      throw new ReviewedRepairError('Reviewed source or draft changed on line ' + line + '.');
    const residue = residueFragments(before, expectedSource);
    const introducesResidue = residueFragments(after, expectedSource).some((fragment) => {
      const index = residue.indexOf(fragment);
      if (index === -1) return true;
      residue.splice(index, 1);
      return false;
    });
    if (
      before === after ||
      introducesResidue ||
      !retainsVerifiedQuotes(before, after, expectedSource)
    )
      throw new ReviewedRepairError('Invalid replacement on line ' + line + '.');
    draftParts[index] = after;
  }
  return draftParts.join('');
}

async function planRepair(tx: DatabaseTransaction, input: ReviewedRepair, lock: boolean) {
  const episodeIds = input.episodes.map(({ episodeId }) => episodeId);
  const query = tx
    .select({
      edition: translations,
      checksum: episodes.rawHtmlChecksum,
      source: {
        body: episodes.normalizedTextJa,
        preface: episodes.prefaceJa,
        afterword: episodes.afterwordJa,
      },
    })
    .from(episodes)
    .innerJoin(translations, eq(translations.id, selectedKoreanEditionId(episodes.id)))
    .where(
      and(
        eq(episodes.novelId, input.novelId),
        isNull(episodes.orphanedAt),
        inArray(episodes.id, episodeIds)
      )
    );
  const rows = lock ? await query.for('share') : await query;
  const byEpisode = new Map(rows.map((row) => [row.edition.episodeId, row]));
  return input.episodes.map(({ episodeId, editionId, sourceChecksum, patches }): EditedEdition => {
    const row = byEpisode.get(episodeId);
    if (
      !row ||
      row.edition.id !== editionId ||
      sourceChecksum === 'unknown' ||
      row.checksum !== sourceChecksum ||
      row.edition.sourceChecksum !== sourceChecksum
    )
      throw new ReviewedRepairError(
        'Selected edition or source revision changed for episode ' + episodeId + '.'
      );
    const { edition, source } = row;
    const changed = {
      body: edition.translatedText,
      preface: edition.translatedPreface,
      afterword: edition.translatedAfterword,
    };
    for (const section of ['body', 'preface', 'afterword'] as const) {
      const edits = patches.filter((patch) => patch.section === section);
      if (edits.length) changed[section] = patchSection(source[section], changed[section], edits);
    }
    return { edition, source, changed };
  });
}

async function checkGlossary(tx: DatabaseTransaction, input: ReviewedRepair) {
  const glossary = input.glossary;
  if (!glossary) return;
  const [current] = await tx
    .select({ version: novelGlossaries.glossaryVersion })
    .from(novelGlossaries)
    .where(eq(novelGlossaries.novelId, input.novelId));
  if ((current?.version ?? 1) !== glossary.expectedVersion)
    throw new ReviewedRepairError('The approved glossary version changed.');
  const terms = await loadConfirmedGlossaryTerms(input.novelId, tx);
  for (const { entryId, before, after } of glossary.spellings) {
    if (before === after || !terms.some((term) => term.id === entryId && term.termKo === before))
      throw new ReviewedRepairError('The approved glossary entry changed: ' + entryId);
  }
}

export async function runReviewedRepair(input: ReviewedRepair, applyDigest?: string) {
  requireUnique(
    input.episodes.map(({ episodeId }) => episodeId),
    'episode'
  );
  requireUnique(input.glossary?.spellings.map(({ entryId }) => entryId) ?? [], 'glossary entry');
  const digest = createHash('sha256')
    .update(JSON.stringify(['reviewed-repair-v1', input]))
    .digest('hex');
  const preview = {
    digest,
    episodes: input.episodes.length,
    lines: input.episodes.reduce((count, episode) => count + episode.patches.length, 0),
    glossarySpellings: input.glossary?.spellings.length ?? 0,
    styleGuide: input.glossary?.styleGuide !== undefined,
  };
  if (applyDigest === undefined) {
    return getDb().transaction(
      async (tx) => {
        await planRepair(tx, input, false);
        await checkGlossary(tx, input);
        return { ...preview, status: 'preview' as const };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' }
    );
  }
  if (digest !== applyDigest)
    throw new ReviewedRepairError('The manifest differs from the preview.');

  return withNovelWork(input.novelId, async ({ db: tx }) => {
    const fingerprint = 'reviewed-repair:' + digest;
    const rows = await tx
      .select({ episodeId: translations.episodeId, editionId: translations.id })
      .from(translations)
      .where(
        and(
          eq(translations.promptFingerprint, fingerprint),
          inArray(
            translations.episodeId,
            input.episodes.map(({ episodeId }) => episodeId)
          )
        )
      );
    if (rows.length === input.episodes.length)
      return { ...preview, status: 'already-applied' as const, editions: rows };

    await lockGlossaryMutationAndAssertNoActiveSession(tx, input.novelId);
    const plans = await planRepair(tx, input, true);
    await checkGlossary(tx, input);
    for (const { entryId, after } of input.glossary?.spellings ?? []) {
      const updated = await updateGlossaryEntry(entryId, input.novelId, { termKo: after }, tx);
      if (!updated) throw new ReviewedRepairError('Could not update a reviewed glossary entry.');
    }
    if (input.glossary?.styleGuide !== undefined)
      await updateStyleGuideInTransaction(tx, input.novelId, input.glossary.styleGuide);
    const confirmedTerms = await loadConfirmedGlossaryTerms(input.novelId, tx);
    const editions = await publishEditedEditions(tx, plans, {
      fingerprint,
      confirmedTerms,
      review({ edition, source, changed }) {
        const warnings = validateTranslation({
          sourceText: source.body ?? '',
          translatedText: changed.body ?? '',
          chunkCount: edition.chunkCount,
          confirmedTerms,
        }).filter(({ code }) => code !== 'UNTRANSLATED_SEGMENTS');
        const { findings } = inspectResidue(source, changed);
        if (findings.length)
          warnings.push({
            code: 'UNTRANSLATED_SEGMENTS',
            severity: 'warning',
            message:
              'Review remaining Japanese-script fragments: ' +
              findings
                .slice(0, 10)
                .map(({ section, line }) => section + ' ' + line)
                .join(', '),
          });
        const prior = edition.qualityWarnings as QualityWarning[] | null;
        warnings.push(
          ...(Array.isArray(prior) ? prior.filter(({ code }) => code === 'API_TRUNCATION') : [])
        );
        const patches = input.episodes.find(
          ({ episodeId }) => episodeId === edition.episodeId
        )!.patches;
        return {
          qualityWarnings: warnings.length ? warnings : null,
          qualityRepair: {
            reviewedRepair: {
              digest,
              lines: patches.map(({ section, line }) => ({ section, line })),
            },
          },
        };
      },
    });
    return { ...preview, status: 'applied' as const, editions };
  });
}
