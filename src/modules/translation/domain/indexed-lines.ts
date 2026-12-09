import {
  hasMatchingLineStructure,
  normalizeNewlines,
  normalizeProviderTranslationText,
} from './line-structure';
import { residueFragments } from './script-residue';

const JAPANESE_SCRIPT_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const silentDialogue = /^「([…‥―—─–！？!?\s]+)」$/u;

export function restoreSilentDialogueQuotes(source: string, translation: string): string {
  if (!source.includes('「') || !hasMatchingLineStructure(source, translation)) return translation;
  const sourceLines = normalizeNewlines(source).split('\n');
  return translation
    .split(/(\r\n|\r|\n)/u)
    .map((line, index) => {
      if (index % 2 !== 0) return line;
      const sourceReaction = sourceLines[index / 2].trim().match(silentDialogue)?.[1];
      if (!sourceReaction) return line;
      const target = line.trim();
      const reaction = target.replace(/^(?:"(.*)"|「(.*)」)$/u, '$1$2');
      if (sourceReaction.normalize('NFKC') !== reaction.normalize('NFKC')) return line;
      return line.replace(target, `“${reaction}”`);
    })
    .join('');
}

export interface IndexedLineEncoding {
  originalLines: string[];
  /** Zero-based offsets into originalLines, in order of the 1-based non-blank line IDs. */
  nonBlankIndices: number[];
  encodedText: string;
}

export interface DecodedIndexedLines {
  text: string;
  exactIdMatch: boolean;
  missingIds: number[];
  usedFallback: boolean;
  parsedCount: number;
  totalCount: number;
}

export function trimTrailingFullwidthSpaces(text: string): string {
  if (!text.includes('\u3000')) return text;
  return text.replace(/[ \t\u3000]+$/gmu, (padding) => padding.replaceAll('\u3000', ''));
}

export function preserveLeadingFullwidthIndent(
  originalLine: string,
  translatedLine: string
): string {
  const trimmed = trimTrailingFullwidthSpaces(translatedLine);
  if (!trimmed) return trimmed;
  const indent = originalLine.match(/^(\u3000+)/)?.[1];
  if (!indent) return trimmed;
  const currentIndent = trimmed.match(/^(\u3000+)/)?.[1] ?? '';
  if (currentIndent.length >= indent.length) return trimmed;
  return `${indent}${trimmed.replace(/^[ \t\u3000]+/, '')}`;
}

export function encodeIndexedLines(sourceText: string): IndexedLineEncoding {
  const originalLines = normalizeNewlines(sourceText).split('\n');
  const nonBlankIndices: number[] = [];
  const encodedLines: string[] = [];

  for (let i = 0; i < originalLines.length; i += 1) {
    const line = originalLines[i]!;
    if (line.trim().length === 0) continue;
    nonBlankIndices.push(i);
    encodedLines.push(`[${nonBlankIndices.length}] ${line}`);
  }

  return {
    originalLines,
    nonBlankIndices,
    encodedText: encodedLines.join('\n'),
  };
}

/**
 * Restores source blank lines and indentation. Sparse IDs or ambiguous merged lines trigger raw
 * newline normalization.
 */
export function decodeIndexedLines(
  rawOutput: string,
  encoding: IndexedLineEncoding,
  sourceText: string
): DecodedIndexedLines {
  const totalCount = encoding.nonBlankIndices.length;
  if (totalCount === 0) {
    return {
      text: normalizeProviderTranslationText(trimTrailingFullwidthSpaces(rawOutput), sourceText),
      exactIdMatch: true,
      missingIds: [],
      usedFallback: false,
      parsedCount: 0,
      totalCount: 0,
    };
  }

  const cleaned = trimTrailingFullwidthSpaces(normalizeNewlines(rawOutput))
    .replace(/^```[^\n]*\n?/, '')
    .replace(/\n?```$/, '')
    .replace(/^\n+|\n+$/g, '');

  const outLines = cleaned.split('\n');
  const byId = new Map<number, string>();
  let lastId = 0;
  let hasDuplicateId = false;
  let hasEmptyBody = false;
  let hasMergedUnnumberedLine = false;

  for (const rawLine of outLines) {
    const match = rawLine.match(/^\s*\[(\d+)\]\s?(.*)$/);
    if (match) {
      const id = Number(match[1]);
      const body = match[2] ?? '';
      if (id >= 1 && id <= totalCount) {
        if (!body.trim()) {
          hasEmptyBody = true;
          lastId = 0;
        } else if (byId.has(id)) {
          hasDuplicateId = true;
          lastId = 0;
        } else {
          byId.set(id, body);
          lastId = id;
        }
      }
    } else if (lastId > 0 && rawLine.trim().length > 0 && byId.has(lastId)) {
      byId.set(lastId, `${byId.get(lastId)} ${rawLine.trim()}`);
      hasMergedUnnumberedLine = true;
    }
  }

  const missingIds: number[] = [];
  for (let id = 1; id <= totalCount; id += 1) {
    if (!byId.has(id)) missingIds.push(id);
  }

  if (
    byId.size < Math.ceil(totalCount * 0.5) ||
    (hasMergedUnnumberedLine && missingIds.length > 0)
  ) {
    const fallbackSource =
      byId.size > 0 || hasEmptyBody
        ? cleaned
            .split('\n')
            .map((line) => {
              const m = line.match(/^\s*\[(\d+)\]\s?(.*)$/);
              if (m) {
                const id = Number(m[1]);
                if (id >= 1 && id <= totalCount) return m[2] ?? '';
              }
              return line;
            })
            .join('\n')
        : cleaned;
    return {
      text: normalizeProviderTranslationText(fallbackSource, sourceText),
      exactIdMatch: false,
      missingIds: [],
      usedFallback: true,
      parsedCount: byId.size,
      totalCount,
    };
  }

  const restored = encoding.originalLines.map((orig) => (orig.trim().length === 0 ? orig : ''));
  for (let i = 0; i < totalCount; i += 1) {
    const origIdx = encoding.nonBlankIndices[i]!;
    const id = i + 1;
    const origLine = encoding.originalLines[origIdx]!;
    const translated = byId.get(id) ?? '';
    restored[origIdx] = preserveLeadingFullwidthIndent(origLine, translated);
  }

  return {
    text: restored.join('\n'),
    exactIdMatch: missingIds.length === 0 && !hasDuplicateId && !hasEmptyBody,
    missingIds,
    usedFallback: false,
    parsedCount: byId.size,
    totalCount,
  };
}

export function cleanupJapanesePunctuation(text: string): string {
  if (!/[。、]|["“][「『]/u.test(text)) return cleanupCornerBrackets(text);
  const citations: string[] = [];
  const masked = text.replace(/[^\r\n]+/gu, (line) =>
    mapJapaneseCitations(line, (citation) => {
      const index = citations.length;
      citations.push(citation);
      return `\uE000CITE${index}\uE001`;
    })
  );
  const normalized = masked
    .replace(/(?<=[A-Za-z0-9])。(?=[A-Za-z0-9])/gu, '.')
    .replace(/。(?=[^\s」』”"')）\]】〕〉》.!?])/gu, '. ')
    .replace(/。/g, '.')
    .replace(/(?<=[0-9])、(?=[0-9])/gu, ',')
    .replace(/、(?=[^\s」』”"')）\]】〕〉》,])/gu, ', ')
    .replace(/、/g, ',')
    .replace(/[^\r\n]+/gu, cleanupDoubleWrappedBrackets);
  const restored =
    citations.length === 0
      ? normalized
      : normalized.replace(/\uE000CITE(\d+)\uE001/g, (_, i) => citations[Number(i)] ?? '');
  return cleanupCornerBrackets(restored);
}

function cleanupDoubleWrappedBrackets(line: string): string {
  if (!/["“][「『]/u.test(line)) return line;
  const edits = new Map<number, string>();
  for (const [left, right] of balancedCornerPairs(line)) {
    const before = line[left - 1];
    const after = line[right + 1];
    if ((before === '"' && after === '"') || (before === '“' && after === '”')) {
      edits.set(left - 1, '“');
      edits.set(left, '‘');
      edits.set(right, '’');
      edits.set(right + 1, '”');
    }
  }
  return line.replace(/["“”「」『』]/gu, (mark, index: number) => edits.get(index) ?? mark);
}

export function mapJapaneseCitations(line: string, map: (citation: string) => string): string {
  const openings: number[] = [];
  const citations: { start: number; end: number }[] = [];
  for (const { 0: mark, index } of line.matchAll(/[()（）]/gu)) {
    if (mark === '(' || mark === '（') {
      openings.push(index);
      continue;
    }
    const start = openings.pop();
    if (start === undefined) continue;
    const end = index + 1;
    const citation = line.slice(start, end);
    if (!JAPANESE_SCRIPT_RE.test(citation) || /\p{Script=Hangul}/u.test(citation)) continue;

    while (citations.length && citations[citations.length - 1].start > start) citations.pop();
    citations.push({ start, end });
  }
  let result = '';
  let offset = 0;
  for (const { start, end } of citations) {
    result += line.slice(offset, start) + map(line.slice(start, end));
    offset = end;
  }
  return result + line.slice(offset);
}

function balancedCornerPairs(line: string): [number, number][] {
  const openings: { mark: string; index: number }[] = [];
  const closed: [number, number][] = [];
  const pairs: [number, number][] = [];
  for (const { 0: mark, index } of line.matchAll(/[「」『』]/gu)) {
    if (mark === '「' || mark === '『') {
      openings.push({ mark, index });
      continue;
    }
    const opening = openings.pop();
    if (opening?.mark !== (mark === '」' ? '「' : '『')) {
      openings.length = 0;
      closed.length = 0;
      continue;
    }
    closed.push([opening.index, index]);
    if (openings.length === 0) {
      for (const pair of closed) pairs.push(pair);
      closed.length = 0;
    }
  }
  return pairs;
}

export function cleanupAuthorNoteBrackets(text: string): string {
  return cleanupCornerBrackets(text, 'author-note');
}

export function cleanupBodyBrackets(text: string): string {
  return cleanupCornerBrackets(text, 'body');
}

const titleBefore = /(?:^|[\s\p{P}])(?:책(?:의)? 제목|도서명|책명|책)\s*$/u;
const titleAfter =
  /^(?:\s+|(?:이라는|라는|이란|란)\s+)(?:책|서적|도서|소설|시리즈)(?:은|는|이|가|을|를|의|도)?(?=$|[\s\p{P}])/u;
const skillBefore = /(?:^|[\s\p{P}])(?:스킬|기술|능력)(?:은|는|이|가|을|를)?\s*$/u;
const labelText =
  /^[\p{Script=Hangul}\p{Script=Latin}\d]+(?:[ \t-]+[\p{Script=Hangul}\p{Script=Latin}\d]+)*$/u;
const attachedParticle = /^(?:은|는|이|가|을|를|과|와|으로|로|도|의|에|에서)(?=$|[\s\p{P}])/u;

function namedCornerMarks(line: string, left: number, right: number) {
  const label = line.slice(left + 1, right).trim();
  if (JAPANESE_SCRIPT_RE.test(label)) return;
  const before = line.slice(0, left);
  const after = line.slice(right + 1);
  if (titleBefore.test(before) || titleAfter.test(after)) return ['《', '》'] as const;
  // A nominal term with a particle inside the surrounding prose functions as a label.
  if (
    labelText.test(label) &&
    (skillBefore.test(before) || (before.trim() && attachedParticle.test(after)))
  ) {
    return ['‘', '’'] as const;
  }
}

function cleanupCornerBrackets(text: string, section?: 'body' | 'author-note'): string {
  if (!/[「『]/u.test(text)) return text;
  return text
    .split(/(\r\n|\r|\n)/u)
    .map((line) => {
      if (!/[「『]/u.test(line)) return line;
      const edits = new Map<number, string>();
      const masked = mapJapaneseCitations(line, (citation) => ' '.repeat(citation.length));
      for (const [left, right] of balancedCornerPairs(masked)) {
        if (!line.slice(left + 1, right).trim()) continue;
        const namedMarks = namedCornerMarks(masked, left, right);
        if (namedMarks) {
          edits.set(left, namedMarks[0]);
          edits.set(right, namedMarks[1]);
          continue;
        }
        if (!section) continue;
        if (section === 'body' && JAPANESE_SCRIPT_RE.test(masked.slice(left + 1, right))) continue;
        const doubleQuotes = section === 'body' && line[left] === '「';
        edits.set(left, doubleQuotes ? '“' : '‘');
        edits.set(right, doubleQuotes ? '”' : '’');
      }
      return line.replace(/[「」『』]/gu, (mark, index: number) => edits.get(index) ?? mark);
    })
    .join('');
}

export function applyIndexedLinePatches(
  currentText: string,
  sourceText: string,
  rawPatchOutput: string,
  expectedIds: number[]
): string | null {
  if (expectedIds.length === 0) return currentText;
  const encoding = encodeIndexedLines(sourceText);
  const currentLines = normalizeNewlines(currentText).split('\n');
  if (currentLines.length !== encoding.originalLines.length) return null;

  const cleaned = normalizeNewlines(rawPatchOutput)
    .replace(/^```[^\n]*\n?/, '')
    .replace(/\n?```$/, '')
    .replace(/^\n+|\n+$/g, '');
  const patchLines = cleaned.split('\n');
  if (patchLines.length !== expectedIds.length) return null;
  const updated = [...currentLines];
  for (const [index, line] of patchLines.entries()) {
    const match = line.match(/^\s*\[(\d+)\]\s?(.*)$/);
    if (!match) return null;
    const id = Number(match[1]);
    const body = cleanupJapanesePunctuation(match[2] ?? '');
    if (id !== expectedIds[index] || !body.trim()) return null;
    const origIdx = encoding.nonBlankIndices[id - 1];
    if (origIdx === undefined) return null;
    const origLine = encoding.originalLines[origIdx]!;
    if (residueFragments(body, origLine).length > 0) return null;
    updated[origIdx] = preserveLeadingFullwidthIndent(origLine, body);
  }

  return updated.join('\n');
}
