import { describe, expect, it } from 'vitest';
import {
  findGlossaryHits,
  renderChunkActiveReference,
  TRANSLATION_CONTEXT_CONTRACT_VERSION,
  renderTranslationContextPack,
} from '@/modules/translation/application/translation-context-pack';

describe('translation context pack', () => {
  it('selects current-source glossary hits by importance', () => {
    const hits = findGlossaryHits(
      [
        { termJa: '王都', termKo: '왕도', category: 'place', importance: 3 },
        { termJa: 'リナ', termKo: '리나', category: 'character', importance: 5 },
        { termJa: '未登場', termKo: '미등장', category: 'term', importance: 5 },
      ],
      'リナは王都へ向かった。'
    );

    expect(hits.map((entry) => entry.termJa)).toEqual(['リナ', '王都']);
  });

  it('does not match short katakana terms inside longer katakana names', () => {
    const hits = findGlossaryHits(
      [
        { termJa: 'リナ', termKo: '리나', category: 'character', importance: 5 },
        { termJa: 'カリナ', termKo: '카리나', category: 'character', importance: 4 },
      ],
      'カリナは王都へ向かった。'
    );

    expect(hits.map((entry) => entry.termJa)).toEqual(['カリナ']);
  });

  it('never sends a clipped glossary mapping when another full mapping fits', () => {
    const pack = renderTranslationContextPack({
      glossaryHits: [
        { termJa: '長語', termKo: '길'.repeat(1_000), category: 'term', importance: 5 },
        { termJa: '王都', termKo: '왕도', category: 'place', importance: 4 },
      ],
      maxChars: 400,
    });
    expect(pack).not.toContain('長語');
    expect(pack).toContain('王都 -> 왕도');
  });

  it('renders rolling summary, matched terms, and recent translated tails', () => {
    const pack = renderTranslationContextPack({
      rollingSummary: 'The protagonist reached the capital.',
      glossaryHits: [{ termJa: '王都', termKo: '왕도', category: 'place', importance: 3 }],
      recentEpisodes: [
        {
          episodeNumber: 4,
          titleJa: '出発',
          sourceText: '旅立ちの朝、彼らは門を出た。',
          translatedText: '여행을 떠나는 아침, 그들은 성문을 나섰다.',
        },
      ],
    });

    expect(pack).toContain('Story memory:');
    expect(pack).toContain('王都 -> 왕도');
    expect(pack).toContain('Episode 4: 出発');
    expect(pack).toContain('Korean tail:');
  });

  it('bounds the rendered context pack', () => {
    const pack = renderTranslationContextPack({
      rollingSummary: 'a'.repeat(500),
      recentEpisodes: [
        {
          episodeNumber: 1,
          titleJa: null,
          sourceText: 'b'.repeat(500),
          translatedText: 'c'.repeat(500),
        },
      ],
      maxChars: 240,
      recentSnippetChars: 120,
    });

    expect(pack?.length).toBeLessThanOrEqual(240);
    expect(pack).toContain('[truncated]');
  });

  it('reserves context budget for recent bilingual tails before clipping older summary text', () => {
    const pack = renderTranslationContextPack({
      rollingSummary: 'summary '.repeat(500),
      glossaryHits: [{ termJa: '王都', termKo: '왕도', category: 'place', importance: 5 }],
      recentEpisodes: [
        {
          episodeNumber: 7,
          titleJa: '帰還',
          sourceText: '日本語の直近文脈。'.repeat(100),
          translatedText: '한국어 최근 문맥.'.repeat(100),
        },
      ],
      maxChars: 1_600,
      recentSnippetChars: 500,
    });

    expect(pack?.length).toBeLessThanOrEqual(1_600);
    expect(pack).toContain('Recent translated context:');
    expect(pack).toContain('Korean tail:');
  });

  it('keeps both glossary and recent bilingual tails within their shared budget', () => {
    const pack = renderTranslationContextPack({
      glossaryHits: [
        { termJa: '王都', termKo: '왕도', category: 'place', importance: 5 },
        { termJa: 'リナ', termKo: '리나', category: 'character', importance: 4 },
      ],
      recentEpisodes: [
        {
          episodeNumber: 8,
          titleJa: '再会',
          sourceText: `${'earlier Japanese context '.repeat(100)}JP-TAIL-MARKER`,
          translatedText: `${'earlier Korean context '.repeat(100)}KO-TAIL-MARKER`,
        },
      ],
      maxChars: 1_200,
      recentSnippetChars: 300,
    });

    expect(pack?.length).toBeLessThanOrEqual(1_200);
    expect(pack).toContain('Current-episode glossary hits:');
    expect(pack).toContain('王都 -> 왕도');
    expect(pack).toContain('Recent translated context:');
    expect(pack).toContain('Japanese tail:');
    expect(pack).toContain('JP-TAIL-MARKER');
    expect(pack).toContain('Korean tail:');
    expect(pack).toContain('KO-TAIL-MARKER');
  });

  it('prioritizes the closest recent episode when a small context budget clips history', () => {
    const pack = renderTranslationContextPack({
      recentEpisodes: [
        {
          episodeNumber: 8,
          titleJa: null,
          sourceText: `${'old source '.repeat(100)}OLDER-JP-TAIL`,
          translatedText: `${'old target '.repeat(100)}OLDER-KO-TAIL`,
        },
        {
          episodeNumber: 9,
          titleJa: null,
          sourceText: `${'new source '.repeat(100)}NEWEST-JP-TAIL`,
          translatedText: `${'new target '.repeat(100)}NEWEST-KO-TAIL`,
        },
      ],
      maxChars: 600,
      recentSnippetChars: 160,
    });

    expect(pack?.length).toBeLessThanOrEqual(600);
    expect(pack).toContain('Episode 9');
    expect(pack).toContain('NEWEST-JP-TAIL');
    expect(pack).toContain('NEWEST-KO-TAIL');
  });

  it('renders author-supplied ruby readings and character/honorific notes in the context pack', () => {
    const pack = renderTranslationContextPack({
      glossaryHits: [
        {
          termJa: 'リナ',
          termKo: '리나',
          category: 'character',
          importance: 5,
          notes: '주인공에게 반말 사용',
        },
        {
          termJa: '王都',
          termKo: '왕도',
          category: 'place',
          importance: 3,
          notes: '수도 이름',
        },
      ],
      authorReadings: [{ base: '彼女', reading: 'アリス' }],
    });

    expect(pack).toContain('리나 (character, importance 5 — 주인공에게 반말 사용)');
    expect(pack).not.toContain('수도 이름');
    expect(pack).toContain('Author-supplied ruby readings');
    expect(pack).toContain('- 彼女 (アリス)');
  });

  it('renders only chunk-occurring glossary terms and author rubies for <active_reference>', () => {
    const ref = renderChunkActiveReference({
      sourceText: 'アルベルトは禁忌に触れた。',
      confirmedTerms: [
        { termJa: 'アル', termKo: '아르', category: 'character', importance: 5 },
        {
          termJa: 'アルベルト',
          termKo: '알베르트',
          category: 'character',
          importance: 5,
          notes: '황태자',
        },
        { termJa: '未登場', termKo: '미등장', category: 'term', importance: 4 },
      ],
      authorReadings: [
        { base: '禁忌', reading: 'タブー' },
        { base: '星喰い', reading: 'スターイーター' },
      ],
    });

    expect(ref).toContain('- アルベルト → 알베르트 (황태자)');
    expect(ref).not.toContain('아르');
    expect(ref).not.toContain('미등장');
    expect(ref).toContain('- 禁忌 (タブー)');
    expect(ref).not.toContain('星喰い');
  });
});

it('injects an implicit given name only where it occurs and keeps full-name spacing', () => {
  const confirmedTerms = [
    {
      termJa: 'カーク＝ライト',
      termKo: '커크=라이트',
      category: 'character',
      importance: 4,
    },
  ];
  expect(renderChunkActiveReference({ sourceText: 'カークが来た。', confirmedTerms })).toContain(
    'カーク → 커크'
  );
  const full = renderChunkActiveReference({ sourceText: 'カーク・ライトが来た。', confirmedTerms });
  expect(full).toContain('カーク＝ライト → 커크 라이트');
  expect(full).not.toContain('カーク → 커크');
  expect(
    renderChunkActiveReference({
      sourceText: 'カークが来た。',
      confirmedTerms: [
        ...confirmedTerms,
        { ...confirmedTerms[0], termJa: 'カーク・クレイ', termKo: '카크 클레이' },
      ],
    })
  ).toBeUndefined();
});

describe('chunk-local author emphasis', () => {
  const heading =
    'Author-supplied emphasis dots (mark the corresponding Korean key word with (・・・) right after the word):';

  it('includes only distinct, present phrases alongside confirmed names and ruby readings', () => {
    expect(TRANSLATION_CONTEXT_CONTRACT_VERSION).toBe('story-recap-active-reference-v7');
    const reference = renderChunkActiveReference({
      sourceText: 'アルベルトは運よく資料を見つけた。',
      authorEmphasis: ['違和感がない', '運よく', '運よく', '', ' '],
      authorReadings: [{ base: '資料', reading: 'データ' }],
      confirmedTerms: [
        { termJa: 'アルベルト', termKo: '알베르트', category: 'character', importance: 5 },
      ],
    });

    expect(reference).toContain('- アルベルト → 알베르트');
    expect(reference).toContain(`${heading}\n- 運よく\n\n`);
    expect(reference).toContain('- 資料 (データ)');
    expect(reference).not.toContain('違和感がない');
    expect(
      renderChunkActiveReference({
        sourceText: '彼は静かに待った。',
        authorEmphasis: ['運よく'],
      })
    ).toBeUndefined();
  });

  it('uses complete rows within the shared budget and omits an empty section', () => {
    const expected = `${heading}\n- 運よく`;
    const input = {
      sourceText: '運よく資料を見つけた。違和感がない。',
      authorEmphasis: ['違和感がない', '運よく'],
      authorReadings: [{ base: '資料', reading: 'データ' }],
    };

    expect(renderChunkActiveReference({ ...input, maxChars: expected.length })).toBe(expected);
    expect(
      renderChunkActiveReference({
        ...input,
        authorReadings: [],
        maxChars: expected.length - 1,
      })
    ).toBeUndefined();
  });
});
