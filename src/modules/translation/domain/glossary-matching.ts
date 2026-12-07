import { isGlossaryName } from './glossary-entry';

const katakanaName = /^[\u30A1-\u30FAー]+(?:[=＝・][\u30A1-\u30FAー]+)+$/u;
const katakanaGivenName = /^[\u30A1-\u30FAー]{3,}$/u;
const nameParts = /[=＝・]/u;
const nameSeparator = /(?<=\p{L})[ \t]*[=＝][ \t]*(?=\p{L})/gu;

export function sourceContainsGlossaryTerm(
  sourceText: string,
  termJa: string,
  implicitShortName = false
): boolean {
  const term = termJa.trim();
  if (!term) return false;
  if (implicitShortName) {
    return new RegExp(
      `(?<![\\u30A0-\\u30FF＝=])${escapeRegExp(term)}(?![\\u30A0-\\u30FF＝=])`,
      'u'
    ).test(sourceText);
  }
  if (katakanaName.test(term)) {
    const name = term.split(nameParts).map(escapeRegExp).join('[=＝・]');
    return new RegExp(`(?<![\\u30A1-\\u30FAー])${name}(?![\\u30A1-\\u30FAー])`, 'u').test(
      sourceText
    );
  }
  if (isShortKatakanaTerm(term)) {
    const pattern = new RegExp(
      `(?<![\\u30A0-\\u30FFー])${escapeRegExp(term)}(?![\\u30A0-\\u30FFー])`,
      'u'
    );
    return pattern.test(sourceText);
  }
  return sourceText.includes(term);
}

export function normalizeKoreanForMatching(value: string): string {
  return value.replace(/\s+/g, '').toLowerCase();
}

export interface GlossaryCheckTerm {
  termJa: string;
  termKo: string;
  category?: string;
  importance?: number;
  implicitShortName?: true;
}

export function glossaryTermsForSource<T extends GlossaryCheckTerm>(
  sourceText: string,
  confirmedTerms: readonly T[]
): T[] {
  return confirmedTerms.filter(
    (term) =>
      term.termKo.trim() &&
      isAutomatedGlossaryCheckEligible(term) &&
      sourceContainsGlossaryTerm(sourceText, term.termJa, term.implicitShortName)
  );
}

export function dropsGlossarySpelling(
  terms: readonly GlossaryCheckTerm[],
  draft: string,
  candidate: string
): boolean {
  return terms.some(({ termKo }) => candidate.split(termKo).length < draft.split(termKo).length);
}

export function formatGlossaryNameSpacing<T extends GlossaryCheckTerm>(term: T): T {
  if (
    term.category !== 'character' ||
    (!katakanaName.test(term.termJa.trim()) && term.termJa.search(nameSeparator) === -1)
  )
    return term;
  const termKo = term.termKo.replace(nameSeparator, ' ');
  return termKo === term.termKo ? term : { ...term, termKo };
}

function shortNameParts(term: GlossaryCheckTerm) {
  if (term.category !== 'character') return null;
  const ja = term.termJa.trim().split(nameParts);
  const ko = formatGlossaryNameSpacing(term).termKo.trim().split(/\s+/u);
  const termJa = ja[0].trim();
  return ja.length === 2 && ja[1].trim() && ko.length === 2 && katakanaGivenName.test(termJa)
    ? { termJa, termKo: ko[0] }
    : null;
}

export function deriveImplicitShortNameForEntry(
  entry: GlossaryCheckTerm,
  allConfirmedTerms: readonly GlossaryCheckTerm[]
) {
  const short = shortNameParts(entry);
  if (!short) return null;
  return expandConfirmedGlossaryTerms([entry, ...allConfirmedTerms]).some(
    (term) => term.implicitShortName && term.termJa === short.termJa && term.termKo === short.termKo
  )
    ? short
    : null;
}

export function expandConfirmedGlossaryTerms<T extends GlossaryCheckTerm>(
  confirmedTerms: readonly T[]
) {
  const normalized = confirmedTerms.map(formatGlossaryNameSpacing);
  const explicit = new Set(normalized.map(({ termJa }) => termJa.trim()));
  const aliases = new Map<string, { term: T; termKo: string } | null>();
  for (const term of normalized) {
    const short = shortNameParts(term);
    if (!short || explicit.has(short.termJa)) continue;
    const { termJa, termKo } = short;
    const previous = aliases.get(termJa);
    if (previous === null) continue;
    if (previous && previous.termKo !== termKo) {
      aliases.set(termJa, null);
    } else if (
      !previous ||
      (term.importance ?? 0) > (previous.term.importance ?? 0) ||
      (term.importance === previous.term.importance && term.termJa < previous.term.termJa)
    ) {
      aliases.set(termJa, { term, termKo });
    }
  }
  return [
    ...normalized,
    ...Array.from(aliases).flatMap(([termJa, alias]) =>
      alias
        ? [
            {
              ...alias.term,
              termJa,
              termKo: alias.termKo,
              id: undefined,
              placeBaseId: undefined,
              implicitShortName: true as const,
            },
          ]
        : []
    ),
  ];
}

export function isAutomatedGlossaryCheckEligible(term: {
  termJa: string;
  category?: string;
}): boolean {
  if (term.category !== undefined && !isGlossaryName(term)) return false;
  const trimmed = term.termJa.trim();
  if (!trimmed) return false;
  if ([...trimmed].length === 1 && /[\u4E00-\u9FFF]/u.test(trimmed)) return false;
  return true;
}

function isShortKatakanaTerm(termJa: string): boolean {
  return termJa.length <= 4 && /^[\u30A0-\u30FFー]+$/u.test(termJa);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
