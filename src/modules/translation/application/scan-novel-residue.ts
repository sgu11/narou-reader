import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { getDb, type Database, type DatabaseTransaction } from '@/lib/db/client';
import { episodes, translations } from '@/lib/db/schema';
import { hasMatchingWarning, selectedKoreanEditionId } from './quality-warning-sql';
import { withNovelWork } from '@/modules/jobs/application/novel-work-transaction';
import { isValidUuid } from '@/lib/validation';
import { inspectResidue } from '../domain/script-residue';
import {
  buildResidueWarning,
  RESIDUE_WARNING_CODE,
  type QualityWarning,
} from './quality-validation';

export { RESIDUE_WARNING_CODE } from './quality-validation';

const pageSize = 20;

export function parseResidueCursor(value: string) {
  const parts = value.split(':');
  if (parts.length !== 2 || !/^-?\d{1,10}$/.test(parts[0]) || !isValidUuid(parts[1])) return null;
  const episodeNumber = Number(parts[0]);
  if (episodeNumber < -2147483648 || episodeNumber > 2147483647) return null;
  return { episodeNumber, episodeId: parts[1] };
}

export async function readQualityEditionPage(
  db: Database | DatabaseTransaction,
  novelId: string,
  after: ReturnType<typeof parseResidueCursor>,
  {
    flaggedOnly,
    episodeIds,
    canonicalOnly,
  }: {
    flaggedOnly?: boolean;
    episodeIds?: string[];
    canonicalOnly?: boolean;
  } = {}
) {
  const rows = await db
    .select({
      episodeId: episodes.id,
      episodeNumber: episodes.episodeNumber,
      translationId: translations.id,
      editionChecksum: translations.sourceChecksum,
      sourceChecksum: episodes.rawHtmlChecksum,
      source: {
        body: episodes.normalizedTextJa,
        preface: episodes.prefaceJa,
        afterword: episodes.afterwordJa,
      },
      draft: {
        body: translations.translatedText,
        preface: translations.translatedPreface,
        afterword: translations.translatedAfterword,
      },
      qualityWarnings: translations.qualityWarnings,
      chunkCount: translations.chunkCount,
    })
    .from(episodes)
    .innerJoin(translations, eq(translations.id, selectedKoreanEditionId(episodes.id)))
    .where(
      and(
        eq(episodes.novelId, novelId),
        isNull(episodes.orphanedAt),
        canonicalOnly ? eq(translations.isCanonical, true) : undefined,
        episodeIds === undefined
          ? undefined
          : sql`${episodes.id} in (select value::uuid from jsonb_array_elements_text(${JSON.stringify(episodeIds)}::jsonb))`,
        flaggedOnly
          ? hasMatchingWarning(translations.qualityWarnings, {
              code: RESIDUE_WARNING_CODE,
              actionable: true,
            })
          : undefined,
        after
          ? sql`(${episodes.episodeNumber}, ${episodes.id}) > (${after.episodeNumber}::int, ${after.episodeId}::uuid)`
          : undefined
      )
    )
    .orderBy(asc(episodes.episodeNumber), asc(episodes.id))
    .limit(pageSize + 1);
  const items = rows.slice(0, pageSize);
  const last = items.at(-1);
  return {
    items,
    next: rows.length > pageSize && last ? last.episodeNumber + ':' + last.episodeId : null,
  };
}

export async function scanNovelResidue(
  novelId: string,
  after: ReturnType<typeof parseResidueCursor> = null,
  flaggedOnly = false,
  episodeIds?: string[],
  db: Database | DatabaseTransaction = getDb()
) {
  const page = await readQualityEditionPage(db, novelId, after, { flaggedOnly, episodeIds });
  const findings = page.items.flatMap(
    ({
      episodeId,
      episodeNumber,
      translationId,
      editionChecksum,
      sourceChecksum,
      source,
      draft,
    }) => {
      const report = inspectResidue(source, draft);
      const lines = report.findings.length;
      if (!lines) return [];
      const current =
        !!sourceChecksum && sourceChecksum !== 'unknown' && sourceChecksum === editionChecksum;
      const repairable = current && report.repairable;
      const reason = current ? report.reason : ('source_changed' as const);
      return [{ episodeId, episodeNumber, translationId, lines, repairable, reason }];
    }
  );
  return { checked: page.items.length, next: page.next, findings };
}

export async function storeQualityEditionWarnings(
  db: DatabaseTransaction,
  row: { translationId: string; episodeId: string; sourceChecksum: string | null },
  warnings: QualityWarning[],
  canonicalOnly = false
): Promise<boolean> {
  const nextWarnings = warnings.length ? warnings : null;
  const updated = await db
    .update(translations)
    .set({ qualityWarnings: nextWarnings })
    .where(
      and(
        eq(translations.id, row.translationId),
        eq(translations.status, 'available'),
        canonicalOnly ? eq(translations.isCanonical, true) : undefined,
        sql`${translations.qualityWarnings} is distinct from ${nextWarnings === null ? null : JSON.stringify(nextWarnings)}::jsonb`,
        sql`exists (
          select 1 from episodes e
          where e.id = ${row.episodeId}
            and e.orphaned_at is null
            and e.raw_html_checksum is not distinct from ${row.sourceChecksum}
            and ${translations.id} = ${selectedKoreanEditionId(sql`e.id`)}
        )`
      )
    )
    .returning({ id: translations.id });
  return updated.length > 0;
}

export async function refreshNovelResidueWarnings(novelId: string) {
  const summary = { scanned: 0, flagged: 0 };
  let after: ReturnType<typeof parseResidueCursor> = null;
  do {
    const page = await withNovelWork(novelId, async ({ db }) => {
      const { items, next } = await readQualityEditionPage(db, novelId, after);
      let flagged = 0;
      for (const row of items) {
        const residueWarning = buildResidueWarning(inspectResidue(row.source, row.draft).findings);
        const previous = Array.isArray(row.qualityWarnings) ? row.qualityWarnings : [];
        const warnings = previous.filter((warning) => warning?.code !== RESIDUE_WARNING_CODE);
        if (residueWarning) {
          flagged++;
          warnings.push(residueWarning);
        } else if (warnings.length === previous.length) {
          continue;
        }
        await storeQualityEditionWarnings(db, row, warnings);
      }
      return { scanned: items.length, flagged, next };
    });
    summary.scanned += page.scanned;
    summary.flagged += page.flagged;
    after = page.next ? parseResidueCursor(page.next) : null;
  } while (after);
  return summary;
}
