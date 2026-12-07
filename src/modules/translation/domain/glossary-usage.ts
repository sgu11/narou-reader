import { isGlossaryName } from './glossary-entry';
import { hasMatchingLineStructure, normalizeNewlines } from './line-structure';
import { isAutomatedGlossaryCheckEligible } from './glossary-matching';

export type GlossarySection = 'body' | 'preface' | 'afterword';
export type GlossaryText = Record<GlossarySection, string | null>;

export interface GlossaryForm {
  id: string;
  termJa: string;
  termKo: string;
  category: string;
  placeBaseId?: string | null;
}

export interface GlossaryOccurrenceLink {
  termId: string;
  section: GlossarySection;
  line: number;
  sourceStart: number;
  sourceEnd: number;
  start: number;
  end: number;
  suffix: string;
}

export interface GlossarySpellingLine {
  section: GlossarySection;
  line: number;
  source: string | null;
  before: string;
  after: string | null;
}

const sections = ['body', 'preface', 'afterword'] as const;
const placeSuffixes = [
  ['防衛戦', '방위전'],
  ['中央区', '중앙구'],
  ['西区', '서구'],
  ['東区', '동구'],
  ['北区', '북구'],
  ['南区', '남구'],
] as const;

export function glossaryPlaceSuffix(baseJa: string, termJa: string): string | undefined {
  return placeSuffixes.find(([ja]) => baseJa + ja === termJa)?.[1];
}

export function matchesComposedSpelling(spelling: string, baseKo: string, suffix: string) {
  return spelling === baseKo + suffix || spelling === baseKo + ' ' + suffix;
}

export function supportsGlossarySpelling(term: { category: string; termJa: string }) {
  return isGlossaryName(term) && isAutomatedGlossaryCheckEligible(term);
}

function literalPositions(text: string, literal: string): number[] {
  const positions: number[] = [];
  if (!literal) return positions;
  for (let start = text.indexOf(literal); start >= 0; start = text.indexOf(literal, start + 1)) {
    positions.push(start);
  }
  return positions;
}

const katakanaOrLatin = /[\p{Script=Katakana}\p{Script=Latin}\p{N}ー]/u;
const wordCharacter = /[\p{L}\p{N}]/u;
const opaqueJapaneseSuffix =
  /^(?:[\p{Script=Han}\p{Script=Katakana}ー]|おくり|ゆき|ごと|がわ|さま)/u;

function hasSourceNameBoundary(text: string, term: GlossaryForm, sourceStart: number) {
  const next = text[sourceStart + term.termJa.length] ?? '';
  const previous = text[sourceStart - 1] ?? '';
  if (/^[\p{Script=Katakana}ー]/u.test(term.termJa) && katakanaOrLatin.test(previous)) return false;
  if (/^\p{Script=Han}/u.test(term.termJa) && /\p{Script=Han}/u.test(previous)) return false;
  return !katakanaOrLatin.test(next);
}

function sourceMentionAt(text: string, term: GlossaryForm, sourceStart: number) {
  const tail = text.slice(sourceStart + term.termJa.length);
  const compound =
    term.category === 'place'
      ? placeSuffixes.find(
          ([ja]) => tail.startsWith(ja) && !opaqueJapaneseSuffix.test(tail.slice(ja.length))
        )
      : undefined;
  if (!compound && opaqueJapaneseSuffix.test(tail)) return null;
  return {
    sourceStart,
    sourceEnd: sourceStart + term.termJa.length + (compound?.[0].length ?? 0),
    suffix: compound?.[1] ?? '',
  };
}

function sourceMention(text: string, term: GlossaryForm) {
  const positions = literalPositions(text, term.termJa).filter((position) =>
    hasSourceNameBoundary(text, term, position)
  );
  return positions.length === 1 ? sourceMentionAt(text, term, positions[0]) : null;
}

const particlePairs = [
  ['이었다', '였다'],
  ['이었', '였'],
  ['이에요', '예요'],
  ['이라고', '라고'],
  ['이라는', '라는'],
  ['이라면', '라면'],
  ['이란', '란'],
  ['으로', '로'],
  ['으로서', '로서'],
  ['으로써', '로써'],
  ['으로부터', '로부터'],
  ['으로는', '로는'],
  ['으로도', '로도'],
  ['으로만', '로만'],
  ['으로의', '로의'],
  ['이랑', '랑'],
  ['이나', '나'],
  ['과', '와'],
  ['과는', '와는'],
  ['과도', '와도'],
  ['과만', '와만'],
  ['이', '가'],
  ['을', '를'],
  ['은', '는'],
  ['아', '야'],
] as const;

const stableParticles = new Set([
  '에',
  '에는',
  '에도',
  '에만',
  '에의',
  '에게',
  '에게는',
  '에게도',
  '에게만',
  '에게서',
  '에게서는',
  '에게서도',
  '에게서만',
  '한테',
  '한테는',
  '한테도',
  '한테만',
  '한테서',
  '한테서는',
  '한테서도',
  '한테서만',
  '께',
  '께는',
  '께도',
  '께만',
  '에서',
  '에서는',
  '에서도',
  '에서만',
  '에서의',
  '부터',
  '부터는',
  '부터도',
  '부터만',
  '부터의',
  '까지',
  '까지는',
  '까지도',
  '까지만',
  '까지의',
  '보다',
  '보다는',
  '보다도',
  '처럼',
  '처럼은',
  '처럼도',
  '처럼만',
  '만큼',
  '만큼은',
  '만큼도',
  '만큼만',
  '만큼의',
  '마저',
  '마저도',
  '조차',
  '조차도',
  '도',
  '만',
  '만은',
  '만도',
  '만의',
  '의',
  '뿐',
  '뿐만',
  '하고',
  '들도',
  '들은',
  '들이',
  '들을',
  '들과',
  '들의',
]);

function conjugatedParticle(word: string, last: string): string | null {
  if (!word || stableParticles.has(word)) return word;
  const pair = particlePairs.find((forms) => forms.some((form) => form === word));
  if (!pair || !/^[가-힣]$/u.test(last)) return null;
  const ending = (last.charCodeAt(0) - 0xac00) % 28;
  return ending === 0 || (ending === 8 && pair[1].startsWith('로')) ? pair[1] : pair[0];
}

function targetMention(
  text: string,
  spelling: string,
  suffix: string,
  replacement = spelling,
  linkedStart?: number
) {
  const positions = literalPositions(text, spelling).filter(
    (start) =>
      (linkedStart === undefined || start === linkedStart) &&
      !wordCharacter.test(text[start - 1] ?? '')
  );
  if (positions.length !== 1) return null;
  const start = positions[0];
  const end = start + spelling.length;
  const remainder = text.slice(end);
  if (!suffix && placeSuffixes.some(([, ko]) => remainder.trimStart().startsWith(ko))) return null;
  const space = suffix ? (remainder.match(/^[ \t]*/u)?.[0] ?? '') : '';
  const form = space + suffix;
  if (!remainder.startsWith(form)) return null;
  const attached = remainder.slice(form.length).match(/^[\p{L}\p{N}]+/u)?.[0] ?? '';
  const quotedParticle = !form && remainder.match(/^[”’」』"')）]([가-힣]+)/u)?.[1];
  if (quotedParticle) {
    const previousParticle = conjugatedParticle(quotedParticle, spelling.at(-1)!);
    if (
      previousParticle === null ||
      previousParticle !== conjugatedParticle(quotedParticle, replacement.at(-1)!)
    )
      return null;
  }
  const next = conjugatedParticle(attached, (replacement + suffix).at(-1)!);
  if (next === null) return null;
  return {
    start,
    end,
    after:
      text.slice(0, start) +
      replacement +
      form +
      next +
      remainder.slice(form.length + attached.length),
  };
}

function decomposeSection(source: string, target: string) {
  return hasMatchingLineStructure(source, target)
    ? { source: normalizeNewlines(source).split('\n'), target: target.split(/(\r\n|\r|\n)/u) }
    : null;
}

function conflictsWithOtherTerm(
  sourceLine: string,
  spelling: string,
  term: GlossaryForm,
  others: readonly GlossaryForm[],
  suffix: string
) {
  return others.some((other) => {
    if (other.id === term.id || other.placeBaseId === term.id) return false;
    if (suffix && glossaryPlaceSuffix(term.termJa, other.termJa) === suffix) {
      return ![term.termKo, spelling].some((ko) =>
        matchesComposedSpelling(other.termKo, ko, suffix)
      );
    }
    return other.termKo === spelling && sourceLine.includes(other.termJa);
  });
}

export function collectGlossaryOccurrenceLinks(
  source: GlossaryText,
  draft: GlossaryText,
  terms: readonly GlossaryForm[]
): GlossaryOccurrenceLink[] {
  const eligible = terms.filter(
    (term) =>
      !term.placeBaseId &&
      supportsGlossarySpelling(term) &&
      !terms.some((base) => {
        const suffix = base.category === 'place' && glossaryPlaceSuffix(base.termJa, term.termJa);
        return suffix && matchesComposedSpelling(term.termKo, base.termKo, suffix);
      })
  );
  const links: GlossaryOccurrenceLink[] = [];
  if (!eligible.length) return links;
  for (const section of sections) {
    const original = source[section];
    const translated = draft[section];
    if (!original || !translated) continue;
    const aligned = decomposeSection(original, translated);
    if (!aligned) continue;
    for (const term of eligible) {
      if (!original.includes(term.termJa) || !translated.includes(term.termKo)) continue;
      for (const [index, sourceLine] of aligned.source.entries()) {
        const mention = sourceMention(sourceLine, term);
        if (
          !mention ||
          conflictsWithOtherTerm(sourceLine, term.termKo, term, terms, mention.suffix)
        )
          continue;
        const target = targetMention(aligned.target[index * 2], term.termKo, mention.suffix);
        if (!target) continue;
        links.push({
          termId: term.id,
          section,
          line: index + 1,
          ...mention,
          start: target.start,
          end: target.end,
        });
      }
    }
  }
  return links.filter(
    (link) =>
      !links.some(
        (other) =>
          other !== link &&
          other.section === link.section &&
          other.line === link.line &&
          other.start < link.end &&
          link.start < other.end
      )
  );
}

export function planGlossarySpelling(input: {
  source: GlossaryText;
  draft: GlossaryText;
  sameSource: boolean;
  term: GlossaryForm;
  previous: string;
  glossary: readonly GlossaryForm[];
  links?: readonly GlossaryOccurrenceLink[] | null;
}) {
  const { source, draft, term, previous, glossary, sameSource, links } = input;
  const changed = { ...draft };
  const lines: GlossarySpellingLine[] = [];
  for (const section of sections) {
    const translated = draft[section];
    if (!translated?.includes(previous)) continue;
    const original = source[section] ?? '';
    const aligned = sameSource && decomposeSection(original, translated);
    const parts = aligned ? aligned.target : translated.split(/(\r\n|\r|\n)/u);
    for (let offset = 0; offset < parts.length; offset += 2) {
      const before = parts[offset];
      if (!before.includes(previous)) continue;
      const line = offset / 2 + 1;
      const sourceLine = aligned ? aligned.source[line - 1] : null;
      const mention = sourceLine ? sourceMention(sourceLine, term) : null;
      const current =
        term.termKo.includes(previous) && mention
          ? targetMention(before, term.termKo, mention.suffix)
          : null;
      if (
        current &&
        literalPositions(before, previous).every(
          (start) => start >= current.start && start + previous.length <= current.end
        )
      )
        continue;
      const existingLink =
        mention &&
        links?.find(
          (link) =>
            link.termId === term.id &&
            link.section === section &&
            link.line === line &&
            link.sourceStart === mention.sourceStart &&
            link.sourceEnd === mention.sourceEnd &&
            link.suffix === mention.suffix &&
            before.slice(link.start, link.end) === previous
        );
      const target = mention
        ? targetMention(before, previous, mention.suffix, term.termKo, existingLink?.start)
        : null;
      const competingLink =
        target &&
        links?.some(
          (link) =>
            link.termId !== term.id &&
            link.section === section &&
            link.line === line &&
            link.start < target.end &&
            target.start < link.end &&
            !glossary.some((entry) => entry.id === link.termId && entry.placeBaseId === term.id)
        );
      const after =
        mention &&
        target &&
        sourceLine &&
        !competingLink &&
        !conflictsWithOtherTerm(sourceLine, previous, term, glossary, mention.suffix)
          ? target.after
          : !mention && sourceLine
            ? replaceRepeatedSpelling(
                sourceLine,
                before,
                term,
                previous,
                glossary,
                links,
                section,
                line
              )
            : null;
      if (after !== null) parts[offset] = after;
      lines.push({ section, line, source: sourceLine, before, after });
    }
    changed[section] = parts.join('');
  }
  return { changed, lines };
}

function replaceRepeatedSpelling(
  sourceLine: string,
  draftLine: string,
  term: GlossaryForm,
  previous: string,
  glossary: readonly GlossaryForm[],
  links: readonly GlossaryOccurrenceLink[] | null | undefined,
  section: GlossarySection,
  line: number
): string | null {
  if (
    term.termKo.includes(previous) ||
    conflictsWithOtherTerm(sourceLine, previous, term, glossary, '')
  )
    return null;
  const sourcePositions = literalPositions(sourceLine, term.termJa);
  const targetPositions = literalPositions(draftLine, previous);
  if (
    sourcePositions.length < 2 ||
    sourcePositions.length !== targetPositions.length ||
    sourcePositions.some(
      (position) =>
        !hasSourceNameBoundary(sourceLine, term, position) ||
        sourceMentionAt(sourceLine, term, position)?.suffix !== ''
    )
  )
    return null;

  let revised = draftLine;
  for (const position of targetPositions.reverse()) {
    if (
      links?.some(
        (link) =>
          link.termId !== term.id &&
          link.section === section &&
          link.line === line &&
          link.start < position + previous.length &&
          position < link.end
      )
    )
      return null;
    const target = targetMention(revised, previous, '', term.termKo, position);
    if (!target) return null;
    revised = target.after;
  }
  return revised;
}
