import { withNovelWork } from '@/modules/jobs/application/novel-work-transaction';
import { loadConfirmedGlossaryTerms } from './load-translation-context';
import { validateTranslation, type QualityWarning } from './quality-validation';
import {
  parseResidueCursor,
  readQualityEditionPage,
  storeQualityEditionWarnings,
} from './scan-novel-residue';

export interface NovelQualityRescanSummary {
  scanned: number;
  updated: number;
  cleared: number;
  flagged: number;
}

export async function rescanNovelQualityWarnings(
  novelId: string
): Promise<NovelQualityRescanSummary> {
  const confirmedTerms = (await loadConfirmedGlossaryTerms(novelId)).sort(
    (left, right) =>
      left.termJa.localeCompare(right.termJa) || left.category.localeCompare(right.category)
  );
  const summary = { scanned: 0, updated: 0, cleared: 0, flagged: 0 };
  let after: ReturnType<typeof parseResidueCursor> = null;

  do {
    const next = await withNovelWork(novelId, async ({ db }) => {
      const { items, next } = await readQualityEditionPage(db, novelId, after, {
        canonicalOnly: true,
      });
      for (const row of items) {
        const { source, draft, chunkCount } = row;
        const warnings = validateTranslation({
          sourceText: source.body ?? '',
          translatedText: draft.body ?? '',
          prefaceText: source.preface,
          translatedPreface: draft.preface,
          afterwordText: source.afterword,
          translatedAfterword: draft.afterword,
          chunkCount,
          confirmedTerms,
        });
        const previous = Array.isArray(row.qualityWarnings) ? row.qualityWarnings : [];
        warnings.push(
          ...previous.filter(
            (warning): warning is QualityWarning =>
              warning?.code === 'API_TRUNCATION' && warning.severity === 'info'
          )
        );

        summary.scanned++;
        if (warnings.length > 0) summary.flagged++;
        if (await storeQualityEditionWarnings(db, row, warnings, true)) {
          summary.updated++;
          if (previous.length > 0 && warnings.length === 0) summary.cleared++;
        }
      }
      return next;
    });
    after = next ? parseResidueCursor(next) : null;
  } while (after);

  return summary;
}
