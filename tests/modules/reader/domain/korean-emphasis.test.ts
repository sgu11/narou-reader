import { describe, expect, it } from 'vitest';
import {
  countFlattenedSourceDots,
  getKoreanEmphasis,
} from '@/modules/reader/domain/korean-emphasis';

it('retains legacy marker counts by source line without counting ordinary punctuation', () => {
  expect(countFlattenedSourceDots('名(な)は…\r\n\r\n人前(・・)と線(・)\n　(・・)')).toEqual({
    2: 2,
  });
  expect(countFlattenedSourceDots('「(・・)」')).toBeUndefined();
  expect(countFlattenedSourceDots('事故《・・》には線(・)\n名《なまえ》と本《 》')).toEqual({
    0: 2,
  });
  expect(countFlattenedSourceDots('《・・》\n本《作品名》')).toBeUndefined();
  expect(countFlattenedSourceDots('名（﹅﹆）と線（･·ㆍ）\r\n名前（……）と （・・）')).toEqual({
    0: 2,
  });
});

describe('getKoreanEmphasis', () => {
  it('replaces the saved marker after the word and leaves the particle outside', () => {
    expect(getKoreanEmphasis('사람들 앞(・・)에', 1)).toEqual([{ start: 4, end: 5, skipTo: 9 }]);
    expect(getKoreanEmphasis('사람들 앞（· ·）에', 1)).toEqual([{ start: 4, end: 5, skipTo: 10 }]);
    expect(getKoreanEmphasis('사고《・・》는 따라붙는 법이다.', 1)).toEqual([
      { start: 0, end: 2, skipTo: 6 },
    ]);
    expect(getKoreanEmphasis('사고《・・》와 재난(・・)이', 2)).toEqual([
      { start: 0, end: 2, skipTo: 6 },
      { start: 8, end: 10, skipTo: 14 },
    ]);
  });

  it.each([
    ['위화감이 없다(……)는', '없다', '는'],
    ['운 좋게(…) 사전 조사를', '좋게', ' 사전 조사를'],
    ['강조（ \t‥… ）만', '강조', '만'],
    ['강조《· ‥》, 공백《 》', '강조', ', 공백《 》'],
  ])('restores the emphasis in %s on a verified source line', (line, word, rest) => {
    const spans = getKoreanEmphasis(line, 1);
    expect(spans).toHaveLength(1);
    const { start, end, skipTo } = spans![0];
    expect(line.slice(start, end)).toBe(word);
    expect(line.slice(skipTo)).toBe(rest);
  });

  it('keeps prose punctuation unless there is corresponding source emphasis', () => {
    expect(getKoreanEmphasis('앞(・・)에', 0)).toBeUndefined();
    expect(getKoreanEmphasis('앞(・・)에', 2)).toBeUndefined();
    expect(getKoreanEmphasis('앞( )에', 1)).toBeUndefined();
    expect(getKoreanEmphasis('말(…) 끝', 0)).toBeUndefined();
    expect(getKoreanEmphasis('앞(・・)에 뒤(・・)에', 1)).toBeUndefined();
    expect(getKoreanEmphasis('사고《・・》는', 0)).toBeUndefined();
    expect(getKoreanEmphasis('사고《・・》는', 2)).toBeUndefined();
    expect(getKoreanEmphasis('책《제목》과 말《…》, 공백《 》', 0)).toBeUndefined();
    expect(getKoreanEmphasis('앞(・・)에 뒤(……)에', 1)).toBeUndefined();
    expect(getKoreanEmphasis('위화감이 없다(……)는', 0)).toBeUndefined();
  });
});
