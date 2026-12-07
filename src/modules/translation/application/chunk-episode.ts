import { codePointBoundaryBefore, sliceTranslationTail } from '../domain/translation-text-boundary';

export const EPISODE_CHUNK_POLICY_VERSION = 'exact-separators-safe-unicode-v6';
export const EPISODE_CHUNK_THRESHOLD = 7_500;
export const EPISODE_TARGET_CHUNK_SIZE = 5_500;
const OVERLAP_TAIL_CHARS = 500;

export interface EpisodeChunk {
  index: number;
  text: string;
  total: number;
  separatorAfter: string;
  overlapSourceTail?: string;
  startLineIndex: number;
  endLineIndex: number;
}

interface RawChunk {
  text: string;
  separatorAfter: string;
  startLineIndex: number;
  endLineIndex: number;
}

interface NewlineBoundary {
  start: number;
  end: number;
  lineIndexBefore: number;
  lineIndexAfter: number;
}

export function shouldChunk(text: string): boolean {
  return text.length > EPISODE_CHUNK_THRESHOLD;
}

export function splitIntoChunks(text: string): EpisodeChunk[] {
  if (!shouldChunk(text)) {
    return [
      {
        index: 0,
        text,
        total: 1,
        separatorAfter: '',
        startLineIndex: 0,
        endLineIndex: countLines(text) - 1,
      },
    ];
  }

  const rawChunks: RawChunk[] = [];
  const boundaries = findNewlineBoundaries(text);
  let start = 0;
  let startLineIndex = 0;

  while (start < text.length) {
    const remaining = text.length - start;
    if (remaining <= EPISODE_TARGET_CHUNK_SIZE) {
      rawChunks.push({
        text: text.slice(start),
        separatorAfter: '',
        startLineIndex,
        endLineIndex: countLines(text.slice(start)) + startLineIndex - 1,
      });
      break;
    }

    const target = start + EPISODE_TARGET_CHUNK_SIZE;
    const newlineBoundary = findLastBoundary(boundaries, start, target);
    if (newlineBoundary) {
      const chunkText = text.slice(start, newlineBoundary.start);
      if (chunkText.length > 0) {
        rawChunks.push({
          text: chunkText,
          separatorAfter: text.slice(newlineBoundary.start, newlineBoundary.end),
          startLineIndex,
          endLineIndex: newlineBoundary.lineIndexBefore,
        });
        start = newlineBoundary.end;
        startLineIndex = newlineBoundary.lineIndexAfter;
        continue;
      }
    }

    const splitAt = findSafeInlineBoundary(text, start, target);
    rawChunks.push({
      text: text.slice(start, splitAt),
      separatorAfter: '',
      startLineIndex,
      endLineIndex: startLineIndex,
    });
    start = splitAt;
  }

  const total = rawChunks.length;
  return rawChunks.map((chunk, index) => ({
    index,
    total,
    ...chunk,
    overlapSourceTail:
      index > 0
        ? sliceTranslationTail(
            `${rawChunks[index - 1]!.text}${rawChunks[index - 1]!.separatorAfter}`,
            OVERLAP_TAIL_CHARS
          )
        : undefined,
  }));
}

/**
 * Uses the supplied source separators. Calls without a source plan fall back to single
 * newlines.
 */
export function reassembleChunks(
  translatedChunks: string[],
  sourceChunks?: Pick<EpisodeChunk, 'separatorAfter'>[]
): string {
  if (translatedChunks.length === 0) return '';
  if (sourceChunks && sourceChunks.length === translatedChunks.length) {
    return translatedChunks
      .map((translated, index) => `${translated}${sourceChunks[index]?.separatorAfter ?? ''}`)
      .join('');
  }
  return translatedChunks.join('\n');
}

function findNewlineBoundaries(text: string): NewlineBoundary[] {
  const boundaries: NewlineBoundary[] = [];
  const matcher = /\n+/g;
  let lineIndexBefore = 0;
  for (let match = matcher.exec(text); match; match = matcher.exec(text)) {
    const start = match.index;
    const end = start + match[0].length;
    if (end < text.length) {
      boundaries.push({
        start,
        end,
        lineIndexBefore,
        lineIndexAfter: lineIndexBefore + match[0].length,
      });
    }
    lineIndexBefore += match[0].length;
  }
  return boundaries;
}

function findLastBoundary(
  boundaries: NewlineBoundary[],
  start: number,
  target: number
): NewlineBoundary | undefined {
  for (let index = boundaries.length - 1; index >= 0; index -= 1) {
    const boundary = boundaries[index]!;
    if (boundary.start <= start) continue;
    if (boundary.start <= target) return boundary;
  }
  return undefined;
}

function findSafeInlineBoundary(text: string, start: number, target: number): number {
  const slice = text.slice(start, target);
  const sentenceBoundary = Math.max(
    slice.lastIndexOf('。'),
    slice.lastIndexOf('！'),
    slice.lastIndexOf('？'),
    slice.lastIndexOf('!'),
    slice.lastIndexOf('?')
  );
  if (sentenceBoundary >= Math.floor(EPISODE_TARGET_CHUNK_SIZE * 0.4)) {
    return start + sentenceBoundary + 1;
  }
  return codePointBoundaryBefore(text, target);
}

function countLines(text: string): number {
  return text.split('\n').length;
}
