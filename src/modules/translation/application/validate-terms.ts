import { isGlossaryName } from '../domain/glossary-entry';
import { glossaryKey } from '../domain/glossary-evidence';
import { sourceContainsGlossaryTerm } from '../domain/glossary-matching';
import { hasMatchingLineStructure, normalizeNewlines } from '../domain/line-structure';

export interface CandidateTerm {
  termJa: string;
  termKo: string;
}

export const GLOSSARY_SELECTION_RULES =
  'Suggest only names that identify particular characters or locations. Classify people and named characters as character, and named geographic locations as place. Exclude titles used as forms of address, skill, item and battle names, factions, generic terms, and ordinary narration. Keep a name even on its first appearance when its identity is clear. Return an empty entries array if there are no qualifying names';

const genericPairs = new Set([
  '先生\t선생님',
  '学校\t학교',
  '魔法\t마법',
  '剣\t검',
  '剣\t칼',
  '王\t왕',
  '王様\t임금님',
  '少女\t소녀',
  '少年\t소년',
  '主人公\t주인공',
  '先輩\t선배',
  '後輩\t후배',
  'さん\t님',
  '様\t님',
  '殿\t님',
  '冒険者\t모험가',
  '騎士\t기사',
  '兵士\t병사',
  '商人\t상인',
  '村\t마을',
  '森\t숲',
  '城\t성',
  '家族\t가족',
  '母\t어머니',
  '父\t아버지',
  '兄\t형',
  '姉\t언니',
  '友達\t친구',
  '友人\t친구',
  '食事\t식사',
  '水\t물',
  '空\t하늘',
  '時間\t시간',
  '世界\t세계',
  '会話\t대화',
  '図書館\t도서관',
  '王国\t왕국',
  '勇者\t용사',
  '回復魔法\t회복마법',
]);

export function shouldSuggestGlossaryTerm(
  term: CandidateTerm & { category: string; importance: number; authorReading?: boolean }
): boolean {
  return isGlossaryName(term) && (Boolean(term.authorReading) || !isTrivialGlossaryPair(term));
}

export function isTrivialGlossaryPair(term: CandidateTerm) {
  return genericPairs.has(`${glossaryKey(term.termJa)}\t${glossaryKey(term.termKo)}`);
}

export interface TermValidationResult<T extends CandidateTerm> {
  accepted: T[];
  rejected: Array<{ term: T; reason: 'missing-source' | 'missing-translation' }>;
}

export function pairedGlossaryLines(source: string, translated: string) {
  if (!source || !translated || !hasMatchingLineStructure(source, translated)) return [];
  const target = normalizeNewlines(translated).split('\n');
  return normalizeNewlines(source)
    .split('\n')
    .map((ja, index) => ({ ja, ko: normalize(target[index]) }));
}

function normalize(s: string): string {
  return s.replace(/\s+/g, '').toLowerCase();
}

export function validateTermsAgainstCorpus<T extends CandidateTerm>(
  candidates: T[],
  corpus: { sourceTexts: string[]; translatedTexts: string[] }
): TermValidationResult<T> {
  const pairs = corpus.sourceTexts.flatMap((source, index) =>
    pairedGlossaryLines(source, corpus.translatedTexts[index] ?? '')
  );

  const accepted: T[] = [];
  const rejected: TermValidationResult<T>['rejected'] = [];

  for (const term of candidates) {
    const ja = term.termJa.trim();
    const ko = normalize(term.termKo);
    if (!ja || !ko) {
      rejected.push({ term, reason: 'missing-source' });
      continue;
    }
    if (!corpus.sourceTexts.some((text) => sourceContainsGlossaryTerm(text, ja))) {
      rejected.push({ term, reason: 'missing-source' });
      continue;
    }
    if (!pairs.some((line) => line.ko.includes(ko) && sourceContainsGlossaryTerm(line.ja, ja))) {
      rejected.push({ term, reason: 'missing-translation' });
      continue;
    }
    accepted.push(term);
  }

  return { accepted, rejected };
}
