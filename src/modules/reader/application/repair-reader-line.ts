import { createHash } from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import { getDb } from '@/lib/db/client';
import { episodes, translations } from '@/lib/db/schema';
import { withNovelWork } from '@/modules/jobs/application/novel-work-transaction';
import { lockGlossaryMutationAndAssertNoActiveSession } from '@/modules/translation/application/glossary-session-guard';
import { loadConfirmedGlossaryTerms } from '@/modules/translation/application/load-translation-context';
import { publishEditedEditions } from '@/modules/translation/application/publish-edited-editions';
import { validateTranslation } from '@/modules/translation/application/quality-validation';
import { selectedKoreanEditionId } from '@/modules/translation/application/quality-warning-sql';
import {
  hasMatchingLineStructure,
  normalizeNewlines,
} from '@/modules/translation/domain/line-structure';
import {
  residueFragments,
  retainsVerifiedQuotes,
} from '@/modules/translation/domain/script-residue';
import {
  readerQualityWarningSchema,
  type LineRepairInput,
  type LineRepairResult,
} from '../api/schemas';

export class ReaderLineRepairError extends Error {
  constructor(
    readonly code:
      'not_found' | 'stale_edition' | 'stale_line' | 'unaligned' | 'invalid_replacement',
    readonly status: 404 | 409 | 422
  ) {
    super(code);
  }
}

export async function repairReaderLine(
  episodeId: string,
  input: LineRepairInput
): Promise<LineRepairResult> {
  const [episode] = await getDb()
    .select({ novelId: episodes.novelId })
    .from(episodes)
    .where(and(eq(episodes.id, episodeId), isNull(episodes.orphanedAt)))
    .limit(1);
  if (!episode) throw new ReaderLineRepairError('not_found', 404);

  return withNovelWork(episode.novelId, async ({ db: tx }) => {
    await lockGlossaryMutationAndAssertNoActiveSession(tx, episode.novelId);
    const [row] = await tx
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
          eq(episodes.id, episodeId),
          eq(episodes.novelId, episode.novelId),
          isNull(episodes.orphanedAt)
        )
      )
      .for('share');
    if (
      !row ||
      row.edition.id !== input.editionId ||
      !row.checksum ||
      row.checksum === 'unknown' ||
      row.edition.sourceChecksum !== row.checksum
    )
      throw new ReaderLineRepairError('stale_edition', 409);

    const { edition, source } = row;
    const { section, line, before, after } = input;
    const changed = {
      body: edition.translatedText,
      preface: edition.translatedPreface,
      afterword: edition.translatedAfterword,
    };
    const sourceSection = source[section];
    const draft = changed[section];
    if (!sourceSection || !draft || !hasMatchingLineStructure(sourceSection, draft))
      throw new ReaderLineRepairError('unaligned', 409);

    const sourceLine = normalizeNewlines(sourceSection).split('\n')[line - 1];
    const parts = draft.split(/(\r\n|\r|\n)/u);
    const index = (line - 1) * 2;
    if (!sourceLine?.trim() || parts[index] !== before)
      throw new ReaderLineRepairError('stale_line', 409);

    const residue = residueFragments(before, sourceLine);
    const introducesResidue = residueFragments(after, sourceLine).some((fragment) => {
      const existing = residue.indexOf(fragment);
      if (existing === -1) return true;
      residue.splice(existing, 1);
      return false;
    });
    if (before === after || introducesResidue || !retainsVerifiedQuotes(before, after, sourceLine))
      throw new ReaderLineRepairError('invalid_replacement', 422);

    parts[index] = after;
    changed[section] = parts.join('');
    const confirmedTerms = await loadConfirmedGlossaryTerms(episode.novelId, tx);
    const qualityWarnings = validateTranslation({
      sourceText: source.body ?? '',
      translatedText: changed.body ?? '',
      prefaceText: source.preface,
      translatedPreface: changed.preface,
      afterwordText: source.afterword,
      translatedAfterword: changed.afterword,
      chunkCount: edition.chunkCount,
      confirmedTerms,
    });
    if (Array.isArray(edition.qualityWarnings)) {
      for (const value of edition.qualityWarnings) {
        const warning = readerQualityWarningSchema.safeParse(value);
        if (warning.success && warning.data.code === 'API_TRUNCATION') {
          qualityWarnings.push(warning.data);
        }
      }
    }

    const digest = createHash('sha256')
      .update(JSON.stringify([episodeId, row.checksum, input]))
      .digest('hex');
    const [receipt] = await publishEditedEditions(tx, [{ edition, source, changed }], {
      fingerprint: 'web-line-repair:' + digest,
      confirmedTerms,
      review: () => ({
        qualityWarnings: qualityWarnings.length ? qualityWarnings : null,
        qualityRepair: { webLineRepair: { section, line } },
      }),
    });
    const [published] = await tx
      .select({ completedAt: translations.completedAt })
      .from(translations)
      .where(eq(translations.id, receipt.editionId));
    return {
      editionId: receipt.editionId,
      translatedText: changed.body,
      translatedPreface: changed.preface,
      translatedAfterword: changed.afterword,
      qualityWarnings,
      origin: 'reviewed-repair',
      completedAt: published.completedAt!.toISOString(),
    };
  });
}
