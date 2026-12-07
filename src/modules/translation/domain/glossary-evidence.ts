import type { GlossaryOccurrence, GlossarySourceEvidence } from './glossary-entry';
import { sourceContainsGlossaryTerm } from './glossary-matching';
import { hasMatchingLineStructure, normalizeNewlines } from './line-structure';

export function glossaryKey(value: string) {
  return value.normalize('NFKC').toLowerCase().replace(/\s+/gu, '');
}

export const GLOSSARY_BULK_CONFIRM_CONFIDENCE = 0.8;

export function isBulkConfirmableGlossaryEntry(
  entry: {
    category?: string;
    reading?: string | null;
    confidence: number | null;
    sourceEvidence?: GlossarySourceEvidence | null;
    suggestionHistory?: readonly unknown[];
  },
  threshold = GLOSSARY_BULK_CONFIRM_CONFIDENCE
) {
  if (
    (entry.category !== 'character' && entry.category !== 'place') ||
    !entry.reading ||
    (entry.confidence ?? 0) < threshold ||
    entry.suggestionHistory?.length ||
    (entry.sourceEvidence?.review && entry.sourceEvidence.review.decision !== 'keep')
  )
    return false;
  const reading = glossaryKey(entry.reading);
  return (
    !!reading &&
    !!entry.sourceEvidence?.occurrences.some(({ ruby }) => ruby && glossaryKey(ruby) === reading)
  );
}

export interface GlossaryEvidenceEpisode {
  episodeId: string;
  episodeNumber: number;
  sourceChecksum: string | null;
  sourceText: string;
  translatedText?: string | null;
  translationId?: string;
  translationChecksum?: string | null;
  authorReadings?: ReadonlyMap<string, string>;
}

const MAX_OCCURRENCES = 3;
const WINDOW = 190;

function excerpt(line: string, term: string, maxLength: number) {
  if (line.length <= maxLength) return line;
  const position = line.indexOf(term);
  const start = Math.max(0, position - Math.floor((maxLength - term.length) / 2));
  return line.slice(start, start + maxLength);
}

export function collectGlossaryEvidence(
  term: { termJa: string; termKo: string },
  rows: readonly GlossaryEvidenceEpisode[]
): GlossarySourceEvidence {
  const matches: GlossaryOccurrence[] = [];
  for (const row of rows) {
    if (!sourceContainsGlossaryTerm(row.sourceText, term.termJa)) continue;
    const sourceLines = normalizeNewlines(row.sourceText).split('\n');
    const translation =
      row.translatedText &&
      row.sourceChecksum &&
      row.translationChecksum === row.sourceChecksum &&
      hasMatchingLineStructure(row.sourceText, row.translatedText)
        ? normalizeNewlines(row.translatedText).split('\n')
        : undefined;
    const found = sourceLines.findIndex(
      (text, index) =>
        sourceContainsGlossaryTerm(text, term.termJa) &&
        Boolean(
          translation?.[index] && glossaryKey(translation[index]).includes(glossaryKey(term.termKo))
        )
    );
    const index =
      found >= 0
        ? found
        : sourceLines.findIndex((text) => sourceContainsGlossaryTerm(text, term.termJa));
    if (index < 0) continue;
    const ko = translation?.[index];
    matches.push({
      episodeId: row.episodeId,
      episodeNumber: row.episodeNumber,
      sourceChecksum: row.sourceChecksum,
      line: index + 1,
      ja: excerpt(sourceLines[index], term.termJa, Math.max(WINDOW, term.termJa.length + 30)),
      previousJa: sourceLines[index - 1]?.trim().slice(-84) || undefined,
      nextJa: sourceLines[index + 1]?.trim().slice(0, 84) || undefined,
      ...(ko && { ko: excerpt(ko, term.termKo, WINDOW), translationId: row.translationId }),
      ruby: row.authorReadings?.get(term.termJa),
    });
    if (matches.length >= MAX_OCCURRENCES) break;
  }
  return { occurrences: matches };
}

export function mergeGlossaryEvidence(
  current?: GlossarySourceEvidence | null,
  incoming?: GlossarySourceEvidence | null
): GlossarySourceEvidence | undefined {
  if (!incoming) return current ?? undefined;
  const byEpisode = new Map<string, GlossaryOccurrence>();
  for (const occurrence of [...(current?.occurrences ?? []), ...incoming.occurrences]) {
    const key = occurrence.episodeId;
    const prior = byEpisode.get(key);
    if (
      !prior ||
      occurrence.sourceChecksum !== prior.sourceChecksum ||
      (!prior.ko && occurrence.ko)
    ) {
      byEpisode.set(key, occurrence);
    }
  }
  return {
    occurrences: [...byEpisode.values()]
      .sort((a, b) => Number(Boolean(b.ko)) - Number(Boolean(a.ko)))
      .slice(0, MAX_OCCURRENCES),
    review: incoming.review ?? current?.review,
  };
}

export function mentionsExternalTitle(term: string, evidence: GlossarySourceEvidence) {
  if (Array.from(term).length < 3 || term.length > 85) return false;
  return evidence.occurrences.some(
    ({ ja, previousJa, nextJa }) =>
      ['「', '『', '《'].some((open, index) =>
        ja.includes(open + term + ['」', '』', '》'][index])
      ) &&
      /映画|劇場版|漫画|マンガ|小説|単行本|文庫|配信|出版|アニメ|原作|番組|ゲーム|著者|出版社/u.test(
        [previousJa, ja, nextJa].join(' ')
      )
  );
}

export function glossaryReviewContext(evidence: GlossarySourceEvidence) {
  return evidence.occurrences.map(({ episodeNumber, line, ja, ko, previousJa, nextJa, ruby }) => ({
    episodeNumber,
    line,
    ja,
    ko,
    previousJa,
    nextJa,
    ruby,
  }));
}
