import { createHash } from 'node:crypto';
import { withNovelWork } from '@/modules/jobs/application/novel-work-transaction';
import { formatGlossaryNameSpacing } from '../domain/glossary-matching';
import type { GlossarySection, GlossaryText } from '../domain/glossary-usage';
import {
  cleanupAuthorNoteBrackets,
  cleanupBodyBrackets,
  cleanupJapanesePunctuation,
} from '../domain/indexed-lines';
import { hasMatchingLineStructure, splitTranslationLines } from '../domain/line-structure';
import { residueFragments, retainsVerifiedQuotes } from '../domain/script-residue';
import { lockGlossaryMutationAndAssertNoActiveSession } from './glossary-session-guard';
import { loadConfirmedGlossaryTerms } from './load-translation-context';
import { EpisodeTranslationActiveError, publishEditedEditions } from './publish-edited-editions';
import { PUNCTUATION_WARNING_CODE, validateEditedTranslation } from './quality-validation';
import { parseResidueCursor, readQualityEditionPage } from './scan-novel-residue';
import { isCurrentAuditEdition, readSemanticAuditEdition } from './semantic-audit';

export interface NovelPunctuationCleanupSummary {
  scanned: number;
  updated: number;
  cleared: number;
  unchanged: number;
  skipped: number;
}

function cleanSection(section: GlossarySection, text: string | null) {
  if (!text) return text;
  const cleaned = cleanupJapanesePunctuation(text);
  return section === 'body' ? cleanupBodyBrackets(cleaned) : cleanupAuthorNoteBrackets(cleaned);
}

function isSafeCleanup(source: string | null, draft: string, candidate: string) {
  if (
    !source ||
    !hasMatchingLineStructure(source, draft) ||
    !hasMatchingLineStructure(draft, candidate)
  )
    return false;
  const sourceLines = splitTranslationLines(source);
  const draftLines = splitTranslationLines(draft);
  return splitTranslationLines(candidate).every(({ index, text }) => {
    const previous = draftLines[index].text;
    if (text === previous) return true;
    const original = sourceLines[index].text;
    const residue = residueFragments(previous, original);
    return (
      retainsVerifiedQuotes(previous, text, original) &&
      residueFragments(text, original).every((fragment) => {
        const position = residue.indexOf(fragment);
        if (position < 0) return false;
        residue.splice(position, 1);
        return true;
      })
    );
  });
}

export async function cleanupNovelPunctuation(
  novelId: string
): Promise<NovelPunctuationCleanupSummary> {
  return withNovelWork(novelId, async ({ db }) => {
    await lockGlossaryMutationAndAssertNoActiveSession(db, novelId);
    const confirmedTerms = (await loadConfirmedGlossaryTerms(novelId, db)).map(
      formatGlossaryNameSpacing
    );
    const summary = { scanned: 0, updated: 0, cleared: 0, unchanged: 0, skipped: 0 };
    let after: ReturnType<typeof parseResidueCursor> = null;

    do {
      const page = await readQualityEditionPage(db, novelId, after, { canonicalOnly: true });
      for (const row of page.items) {
        summary.scanned++;
        const sections = ['body', 'preface', 'afterword'] as const;
        const candidates = sections.flatMap((section) => {
          const text = cleanSection(section, row.draft[section]);
          return text !== null && text !== row.draft[section] ? [{ section, text }] : [];
        });
        if (!candidates.length) {
          summary.unchanged++;
          continue;
        }

        const current = await readSemanticAuditEdition(row.episodeId, db, true);
        if (
          !current ||
          current.novelId !== novelId ||
          !row.sourceChecksum ||
          !isCurrentAuditEdition(current, row.translationId, row.sourceChecksum)
        ) {
          summary.skipped++;
          continue;
        }
        const { source, edition } = current;
        const changed: GlossaryText = { ...row.draft };
        const cleaned: GlossarySection[] = [];
        for (const { section, text } of candidates) {
          if (!isSafeCleanup(source[section], row.draft[section]!, text)) continue;
          changed[section] = text;
          cleaned.push(section);
        }
        if (!cleaned.length) {
          summary.skipped++;
          continue;
        }

        const warnings = validateEditedTranslation(
          source,
          changed,
          edition.chunkCount,
          confirmedTerms,
          edition.qualityWarnings
        );
        const digest = createHash('sha256')
          .update(JSON.stringify([edition.id, changed]))
          .digest('hex');
        try {
          await publishEditedEditions(db, [{ edition, source, changed }], {
            fingerprint: 'punctuation-cleanup:' + digest,
            confirmedTerms,
            review: () => ({
              qualityWarnings: warnings.length ? warnings : null,
              qualityRepair: { punctuationCleanup: { sections: cleaned } },
            }),
          });
        } catch (error) {
          if (!(error instanceof EpisodeTranslationActiveError)) throw error;
          summary.skipped++;
          continue;
        }
        summary.updated++;
        if (!warnings.some(({ code }) => code === PUNCTUATION_WARNING_CODE)) summary.cleared++;
      }
      after = page.next ? parseResidueCursor(page.next) : null;
    } while (after);
    return summary;
  });
}
