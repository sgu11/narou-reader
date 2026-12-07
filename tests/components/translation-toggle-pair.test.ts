import { describe, expect, it } from 'vitest';
import { buildParaPairs } from '@/modules/reader/domain/paragraph-alignment';
import { bilingualSource, bilingualTranslation } from '../browser/bilingual-fixture';

const src = (lines: string[]) => lines.map((text, i) => ({ idx: `p-${i}`, text }));

describe('buildParaPairs', () => {
  it('preserves a matching line structure', () => {
    const result = buildParaPairs(src(['A1', 'B2', 'C3']), '가1\n나2\n다3');
    expect(result.rows).toEqual([
      { kind: 'pair', idx: 'p-0', ja: 'A1', ko: '가1', koLineIndexes: [0] },
      { kind: 'pair', idx: 'p-1', ja: 'B2', ko: '나2', koLineIndexes: [1] },
      { kind: 'pair', idx: 'p-2', ja: 'C3', ko: '다3', koLineIndexes: [2] },
    ]);
    expect(result.mismatch).toBe(false);
    expect(result.sourceNonBlank).toBe(3);
    expect(result.koNonBlank).toBe(3);
  });

  it('emits spacers for blank source paragraphs without consuming ko', () => {
    const result = buildParaPairs(src(['A', '', 'B', '', 'C']), '가\n나\n다');
    expect(result.rows).toEqual([
      { kind: 'pair', idx: 'p-0', ja: 'A', ko: '가', koLineIndexes: [0] },
      { kind: 'spacer' },
      { kind: 'pair', idx: 'p-2', ja: 'B', ko: '나', koLineIndexes: [1] },
      { kind: 'spacer' },
      { kind: 'pair', idx: 'p-4', ja: 'C', ko: '다', koLineIndexes: [2] },
    ]);
    expect(result.mismatch).toBe(false);
  });

  it("drops blank ko lines so they can't shift downstream pairing", () => {
    const result = buildParaPairs(src(['A', 'B', 'C']), '가\n\n나\n\n다');
    expect(result.rows).toEqual([
      { kind: 'pair', idx: 'p-0', ja: 'A', ko: '가', koLineIndexes: [0] },
      { kind: 'pair', idx: 'p-1', ja: 'B', ko: '나', koLineIndexes: [2] },
      { kind: 'pair', idx: 'p-2', ja: 'C', ko: '다', koLineIndexes: [4] },
    ]);
    expect(result.mismatch).toBe(false);
  });

  it('handles ko leading with blank lines from a model preamble', () => {
    const result = buildParaPairs(src(['A', 'B']), '\n가\n나');
    expect(result.rows).toEqual([
      { kind: 'pair', idx: 'p-0', ja: 'A', ko: '가', koLineIndexes: [1] },
      { kind: 'pair', idx: 'p-1', ja: 'B', ko: '나', koLineIndexes: [2] },
    ]);
    expect(result.mismatch).toBe(false);
  });

  it('flags mismatch when non-blank counts differ', () => {
    const result = buildParaPairs(src(['A', 'B', 'C']), '가\n나');
    expect(result.mismatch).toBe(true);
    expect(result.sourceNonBlank).toBe(3);
    expect(result.koNonBlank).toBe(2);
    expect(result.rows[2]).toEqual({
      kind: 'pair',
      idx: 'p-2',
      ja: 'C',
      ko: '',
      koLineIndexes: [],
    });
  });

  it('keeps a new KO-only reply at its position and recovers at the next source paragraph', () => {
    const result = buildParaPairs(src(bilingualSource.split('\n')), bilingualTranslation);
    expect(result.rows).toContainEqual({
      kind: 'pair',
      idx: 'ko-extra-1',
      ja: '',
      ko: '“네.”',
      koLineIndexes: [1],
    });
    expect(result.rows).toContainEqual({
      kind: 'pair',
      idx: 'p-2',
      ja: '店員がうなずくのを確認してから、銀の剣を手に取った。',
      ko: '점원이 고개를 끄덕이는 걸 확인하고 은빛 검을 들어 올렸다.',
      koLineIndexes: [3],
    });
  });

  it('keeps an omitted source line separate and rejoins the subsequent dialogue', () => {
    const original = [
      '出発時刻は7時だった。',
      '',
      '「はい」',
      '',
      '馬車に乗りゆっくりと街を出ていった。',
      '',
      '「ここはどこですか？」',
    ];
    const translation =
      '출발 시각은 7시였다.\n\n마차를 타고 천천히 마을에서 나갔다.\n\n“여기가 어디인가요?”';
    const { rows } = buildParaPairs(src(original), translation);
    expect(rows).toContainEqual({
      kind: 'pair',
      idx: 'p-2',
      ja: '「はい」',
      ko: '',
      koLineIndexes: [],
    });
    expect(rows).toContainEqual({
      kind: 'pair',
      idx: 'p-6',
      ja: original[6],
      ko: '“여기가 어디인가요?”',
      koLineIndexes: [4],
    });
  });

  it('groups a split translation before resuming at the next dialogue', () => {
    const original = [
      '遠い昔から伝わる話は、季節が過ぎる度に少しずつ姿を変えて語り継がれていく。',
      '',
      '「本当ですか？」',
    ];
    const translation =
      '오래전부터 전해진 이야기였다.\n계절마다 조금씩 그 모습을 바꾸며 이어졌다.\n\n“정말인가요?”';
    const { rows } = buildParaPairs(src(original), translation);
    expect(rows[0]).toMatchObject({ idx: 'p-0', ko: translation.split('\n\n')[0] });
    expect(rows.at(-1)).toMatchObject({ idx: 'p-2', ko: '“정말인가요?”' });
  });

  it('trims whitespace from ko lines', () => {
    const result = buildParaPairs(src(['A']), '   가  ');
    expect(result.rows[0]).toEqual({
      kind: 'pair',
      idx: 'p-0',
      ja: 'A',
      ko: '가',
      koLineIndexes: [0],
    });
  });
  it('preserves extra translation paragraphs instead of silently dropping them', () => {
    const result = buildParaPairs(src(['A']), '가\n나\n다');
    expect(result.mismatch).toBe(true);
    expect(result.rows.filter((r) => r.kind === 'pair').map((r) => r.ko)).toEqual([
      '가',
      '나',
      '다',
    ]);
  });
});
