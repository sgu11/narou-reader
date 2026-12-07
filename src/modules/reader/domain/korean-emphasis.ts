export function countFlattenedSourceDots(source: string) {
  if (!source.includes('(・') && !source.includes('（') && !source.includes('《')) return;

  const counts: Record<string, number> = {};
  source.split(/\r\n?|\n/).forEach((line, index) => {
    const matches = line.match(
      /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}](?:\(・+\)|（[・･·ㆍ﹅﹆]+）|《[ \t]*[・･·ㆍ﹅﹆][・･·ㆍ﹅﹆ \t]*》)/gu
    );
    if (matches) counts[index] = matches.length;
  });
  return Object.keys(counts).length > 0 ? counts : undefined;
}

export function getKoreanEmphasis(line: string, expectedMarks = 0) {
  if (expectedMarks <= 0) return;

  const matches = Array.from(
    line.matchAll(
      /(\p{Script=Hangul}+)(?:\([ \t]*[・･·ㆍ﹅﹆…‥][・･·ㆍ﹅﹆…‥ \t]*\)|（[ \t]*[・･·ㆍ﹅﹆…‥][・･·ㆍ﹅﹆…‥ \t]*）|《[ \t]*[・･·ㆍ﹅﹆…‥][・･·ㆍ﹅﹆…‥ \t]*》)/gu
    )
  );
  if (matches.length !== expectedMarks) return;

  return matches.map((match) => {
    const [markedText, word] = match;
    const start = match.index;
    return { start, end: start + word.length, skipTo: start + markedText.length };
  });
}
