import { describe, expect, it } from 'vitest';
import {
  collectGlossaryOccurrenceLinks,
  planGlossarySpelling,
  type GlossaryForm,
} from '@/modules/translation/domain/glossary-usage';

const term: GlossaryForm = {
  id: 'place',
  termJa: 'ストリゴ',
  termKo: '스트리고',
  category: 'place',
};
const section = (body: string) => ({ body, preface: null, afterword: null });

function replaceName(previous: string, next: string, draft: string) {
  const renamed = { ...term, termKo: next };
  return planGlossarySpelling({
    source: section('ストリゴについて述べる。'),
    draft: section(draft),
    sameSource: true,
    term: renamed,
    previous,
    glossary: [renamed],
  }).lines[0]?.after;
}

describe('glossary usage', () => {
  it('requires an unambiguous occurrence in both languages and excludes opaque compounds', () => {
    const preview = planGlossarySpelling({
      source: section(
        '雷が走った。\nストリゴ送りだ。\nストリゴスに行く。\nストリゴとストリゴに行く。\nストリゴ西区が見えた。'
      ),
      draft: section(
        '스트리거가 달렸다.\n스트리거 송치다.\n스트리거에 간다.\n스트리거에 간다.\n스트리거서구가 보였다.'
      ),
      sameSource: true,
      term,
      previous: '스트리거',
      glossary: [term],
    });
    expect(preview.lines.map(({ after }) => after)).toEqual([
      null,
      null,
      null,
      null,
      '스트리고서구가 보였다.',
    ]);
  });

  it('updates repeated same-name mentions only when every occurrence aligns', () => {
    const preview = planGlossarySpelling({
      source: section('ストリゴは遠い。ストリゴに向かう。\nストリゴに行く。ストリゴ送りだ。'),
      draft: section('스트리거는 멀다. 스트리거로 향한다.\n스트리거에 간다. 스트리거 송치다.'),
      sameSource: true,
      term,
      previous: '스트리거',
      glossary: [term],
    });
    expect(preview.lines.map(({ after }) => after)).toEqual([
      '스트리고는 멀다. 스트리고로 향한다.',
      null,
    ]);
  });

  it('attaches offsets to the base instead of storing the battle as an independent location', () => {
    const compound = { ...term, id: 'battle', termJa: 'ストリゴ防衛戦', termKo: '스트리고 방위전' };
    const source = section('「ストリゴ防衛戦」が始まる。');
    const draft = section('“스트리고 방위전”이 시작된다.');
    expect(collectGlossaryOccurrenceLinks(source, draft, [term, compound])).toEqual([
      {
        termId: 'place',
        section: 'body',
        line: 1,
        sourceStart: 1,
        sourceEnd: 8,
        start: 1,
        end: 5,
        suffix: '방위전',
      },
    ]);
    expect(
      collectGlossaryOccurrenceLinks(source, section('철벽전이 시작된다.'), [
        term,
        { ...compound, termKo: '철벽전' },
      ])
    ).toEqual([]);
  });

  it('adjusts a safe particle and rejects stale text or an already-applied longer spelling', () => {
    const source = section('ストリゴに入る。');
    const draft = section('스트리고로 들어간다.');
    const renamed = { ...term, termKo: '스트리고성' };
    const input = {
      source,
      draft,
      sameSource: true,
      term: renamed,
      previous: '스트리고',
      glossary: [renamed],
    };
    const changed = planGlossarySpelling(input);
    expect(changed.changed.body).toBe('스트리고성으로 들어간다.');
    expect(planGlossarySpelling({ ...input, draft: changed.changed }).lines).toEqual([]);
    expect(planGlossarySpelling({ ...input, sameSource: false }).lines[0]?.after).toBeNull();
  });
});

describe('Korean agreement during aligned spelling replacement', () => {
  it.each([
    ['이었다', '였다'],
    ['이었', '였'],
    ['이에요', '예요'],
    ['과는', '와는'],
    ['과도', '와도'],
    ['과만', '와만'],
    ['이란', '란'],
    ['이나', '나'],
  ])('uses ordinary batchim agreement for %s / %s', (closed, open) => {
    expect(replaceName('바람', '바다', `바람${closed}.`)).toBe(`바다${open}.`);
    expect(replaceName('바다', '바람', `바다${open}.`)).toBe(`바람${closed}.`);
    expect(replaceName('바다', '바늘', `바다${open}.`)).toBe(`바늘${closed}.`);
    expect(replaceName('바늘', '바다', `바늘${closed}.`)).toBe(`바다${open}.`);
  });

  it.each([
    ['으로', '로'],
    ['으로서', '로서'],
    ['으로써', '로써'],
    ['으로부터', '로부터'],
    ['으로는', '로는'],
    ['으로도', '로도'],
    ['으로만', '로만'],
    ['으로의', '로의'],
  ])('treats ㄹ batchim as open for %s / %s', (closed, open) => {
    expect(replaceName('바람', '바다', `바람${closed} 이어졌다.`)).toBe(`바다${open} 이어졌다.`);
    expect(replaceName('바람', '바늘', `바람${closed} 이어졌다.`)).toBe(`바늘${open} 이어졌다.`);
    expect(replaceName('바늘', '바람', `바늘${open} 이어졌다.`)).toBe(`바람${closed} 이어졌다.`);
    expect(replaceName('바다', '바늘', `바다${open} 이어졌다.`)).toBe(`바늘${open} 이어졌다.`);
  });

  it.each([
    '하고',
    '한테는',
    '한테도',
    '한테만',
    '에게는',
    '에게도',
    '에게만',
    '에서도',
    '에서는',
    '에서만',
    '에서의',
    '부터는',
    '부터도',
    '까지는',
    '까지도',
    '까지만',
    '처럼은',
    '처럼도',
    '보다는',
    '보다도',
    '만의',
    '들도',
    '들은',
    '들이',
    '들을',
    '들과',
    '들의',
  ])('keeps the whole invariant particle %s with any batchim', (particle) => {
    expect(replaceName('바다', '바람', `바다${particle} 남았다.`)).toBe(`바람${particle} 남았다.`);
    expect(replaceName('바람', '바늘', `바람${particle} 남았다.`)).toBe(`바늘${particle} 남았다.`);
    expect(replaceName('바늘', '바다', `바늘${particle} 남았다.`)).toBe(`바다${particle} 남았다.`);
  });

  it.each([
    '바다다.',
    '바다이다.',
    '바다였지만 돌아왔다.',
    '바다들이받았다.',
    '바다하고서 떠났다.',
    '바다과도기다.',
    '바다나무가 늘어섰다.',
    '앞바다였어요.',
    '“바다”였다.',
    '“바다”나무였다.',
  ])('keeps ambiguous or longer attachments in review (%s)', (draft) => {
    expect(replaceName('바다', '바람', draft)).toBeNull();
  });

  it('leaves invariant particles outside a quoted occurrence intact', () => {
    expect(replaceName('바다', '바람', '“바다”하고 왔다.')).toBe('“바람”하고 왔다.');
  });
});
