export interface TranslationLineSegment {
  index: number;
  text: string;
  startOffset: number;
  endOffset: number;
  isBlank: boolean;
}

export interface TranslationLineStructure {
  lineCount: number;
  blankLineIndexes: number[];
  newlineCount: number;
  startsWithNewline: boolean;
  endsWithNewline: boolean;
}

export function splitTranslationLines(text: string): TranslationLineSegment[] {
  const normalized = normalizeNewlines(text);
  const parts = normalized.split("\n");
  let offset = 0;

  return parts.map((part, index) => {
    const startOffset = offset;
    const endOffset = startOffset + part.length;
    offset = endOffset + (index < parts.length - 1 ? 1 : 0);
    return {
      index,
      text: part,
      startOffset,
      endOffset,
      isBlank: part.trim().length === 0,
    };
  });
}

export function getTranslationLineStructure(text: string): TranslationLineStructure {
  const normalized = normalizeNewlines(text);
  const segments = splitTranslationLines(normalized);
  return {
    lineCount: segments.length,
    blankLineIndexes: segments.filter((segment) => segment.isBlank).map((segment) => segment.index),
    newlineCount: Math.max(0, segments.length - 1),
    startsWithNewline: normalized.startsWith("\n"),
    endsWithNewline: normalized.endsWith("\n"),
  };
}

export function hasMatchingLineStructure(sourceText: string, translatedText: string): boolean {
  const source = getTranslationLineStructure(sourceText);
  const translated = getTranslationLineStructure(translatedText);
  return (
    source.lineCount === translated.lineCount &&
    source.startsWithNewline === translated.startsWithNewline &&
    source.endsWithNewline === translated.endsWithNewline &&
    source.blankLineIndexes.length === translated.blankLineIndexes.length &&
    source.blankLineIndexes.every((index, position) => index === translated.blankLineIndexes[position])
  );
}

export function describeBlankLinePositions(indexes: number[]): string {
  if (indexes.length === 0) return "none";
  const oneBased = indexes.map((index) => index + 1);
  const ranges: string[] = [];
  let start = oneBased[0]!;
  let end = start;
  for (const value of oneBased.slice(1)) {
    if (value === end + 1) {
      end = value;
      continue;
    }
    ranges.push(start === end ? String(start) : `${start}-${end}`);
    start = value;
    end = value;
  }
  ranges.push(start === end ? String(start) : `${start}-${end}`);
  return ranges.join(", ");
}

export function normalizeProviderTranslationText(content: string, sourceText: string): string {
  const source = normalizeNewlines(sourceText);
  let translated = normalizeNewlines(content);
  if (!source.startsWith("\n")) translated = translated.replace(/^\n+/, "");
  if (!source.endsWith("\n")) translated = translated.replace(/\n+$/, "");
  return translated;
}

export function normalizeNewlines(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}
