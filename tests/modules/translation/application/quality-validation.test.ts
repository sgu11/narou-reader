import { warningLines } from '@/modules/reader/domain/warning-lines';
import { describe, it, expect } from 'vitest';
import {
  findMissedGlossaryTerms,
  findMissedGlossaryLines,
  detectJapanesePunctuationLeaks,
  validateTranslation,
} from '@/modules/translation/application/quality-validation';
import { renderChunkActiveReference } from '@/modules/translation/application/translation-context-pack';
import { formatGlossaryNameSpacing } from '@/modules/translation/domain/glossary-matching';

describe('validateTranslation', () => {
  it('flags empty output', () => {
    const warnings = validateTranslation({
      sourceText: 'こんにちは。世界。',
      translatedText: '   ',
      chunkCount: null,
    });
    expect(warnings.some((w) => w.code === 'EMPTY_OUTPUT')).toBe(true);
    expect(warnings[0].severity).toBe('error');
  });

  it('does not flag non-empty output', () => {
    const warnings = validateTranslation({
      sourceText: 'こんにちは。',
      translatedText: '안녕하세요.',
      chunkCount: null,
    });
    expect(warnings.some((w) => w.code === 'EMPTY_OUTPUT')).toBe(false);
  });

  it('flags suspiciously short translation', () => {
    const warnings = validateTranslation({
      sourceText: '長い日本語のテキストがここにあります。十分な長さの文章です。テストテキスト。',
      translatedText: '짧음',
      chunkCount: null,
    });
    expect(warnings.some((w) => w.code === 'SUSPICIOUSLY_SHORT')).toBe(true);
  });

  it('does not flag normal length translation', () => {
    const source = 'こんにちは。今日はいい天気ですね。散歩に行きましょう。お昼ご飯を食べましたか。';
    const translated =
      '안녕하세요. 오늘은 날씨가 좋네요. 산책하러 갑시다. 점심 드셨어요. 배가 부릅니다.';
    const warnings = validateTranslation({
      sourceText: source,
      translatedText: translated,
      chunkCount: null,
    });
    expect(warnings.some((w) => w.code === 'SUSPICIOUSLY_SHORT')).toBe(false);
  });

  it('flags suspiciously long translation', () => {
    const warnings = validateTranslation({
      sourceText: '短いテキスト',
      translatedText: '매우'.repeat(200),
      chunkCount: null,
    });
    expect(warnings.some((w) => w.code === 'SUSPICIOUSLY_LONG')).toBe(true);
  });

  it('flags untranslated Japanese segments', () => {
    const warnings = validateTranslation({
      sourceText: 'こんにちは。世界。',
      translatedText: '안녕. これはまだ日本語ですよ。',
      chunkCount: null,
      confirmedTerms: [],
    });
    expect(warnings.some((w) => w.code === 'UNTRANSLATED_SEGMENTS')).toBe(true);
  });

  it('flags shorter punctuated kana dialogue that previously slipped under 10-char runs', () => {
    const warnings = validateTranslation({
      sourceText: '「それは、本当なのか？」',
      translatedText: '그가 물었다. 「それは、本当なのか？」',
      chunkCount: null,
      confirmedTerms: [],
    });
    expect(warnings.some((w) => w.code === 'UNTRANSLATED_SEGMENTS')).toBe(true);
  });

  it('flags per-line severe omission/compression when line counts match', () => {
    const longJa =
      '彼は長い旅の果てにようやく王都の大きな石造りの門の前に辿り着き、震える手で懐から古びた封蝋付きの手紙を取り出して無表情な番兵に静かに差し出したのだった。';
    const warnings = validateTranslation({
      sourceText: `${longJa}\n次の行。`,
      translatedText: '도착했다.\n다음 줄이다.',
      chunkCount: null,
    });
    expect(warnings.some((w) => w.code === 'SEVERE_LINE_OMISSION')).toBe(true);
  });

  it('does not flag pure Korean translation', () => {
    const warnings = validateTranslation({
      sourceText: 'こんにちは。',
      translatedText: '안녕하세요. 오늘은 날씨가 좋네요. 점심 식사 하셨나요? 배고파요.',
      chunkCount: null,
      confirmedTerms: [],
    });
    expect(warnings.some((w) => w.code === 'UNTRANSLATED_SEGMENTS')).toBe(false);
  });

  it('flags paragraph count mismatch', () => {
    const warnings = validateTranslation({
      sourceText: 'A\n\nB\n\nC\n\nD',
      translatedText: 'A\n\nB',
      chunkCount: null,
    });
    expect(warnings.some((w) => w.code === 'PARAGRAPH_COUNT_MISMATCH')).toBe(true);
  });

  it('does not flag matching paragraph counts', () => {
    const warnings = validateTranslation({
      sourceText: 'A\n\nB\n\nC',
      translatedText: '가\n\n나\n\n다',
      chunkCount: null,
    });
    expect(warnings.some((w) => w.code === 'PARAGRAPH_COUNT_MISMATCH')).toBe(false);
  });

  it('flags moved blank-line structure even when the line count matches', () => {
    const warnings = validateTranslation({
      sourceText: 'A\n\nB',
      translatedText: '가\n나\n',
      chunkCount: null,
    });
    expect(warnings.some((warning) => warning.code === 'BLANK_LINE_STRUCTURE_MISMATCH')).toBe(true);
  });

  it('flags possible truncation without sentence ending', () => {
    const longPara = '이것은 긴 문장인데 마지막에 마침표 없이 끝나는 중간이에';
    const warnings = validateTranslation({
      sourceText: 'こんにちは。世界。'.repeat(10),
      translatedText: longPara.repeat(5),
      chunkCount: null,
    });
    expect(warnings.some((w) => w.code === 'POSSIBLE_TRUNCATION')).toBe(true);
  });

  it('does not flag Korean text ending with sentence punctuation', () => {
    const warnings = validateTranslation({
      sourceText: 'こんにちは。世界。'.repeat(10),
      translatedText: '이 문장은 마침표로 끝납니다. 한국어를 했습니다. 완료했습니다.',
      chunkCount: null,
    });
    expect(warnings.some((w) => w.code === 'POSSIBLE_TRUNCATION')).toBe(false);
  });

  it('recognizes a conventional Korean ending inside the new dialogue quotes', () => {
    const warnings = validateTranslation({
      sourceText: '話はまだ終わっていない。'.repeat(12),
      translatedText: `“${'이야기는 여기서 다 끝난 게 아니라고 했다. '.repeat(8)}계속”`,
      chunkCount: null,
    });
    expect(warnings.some((warning) => warning.code === 'POSSIBLE_TRUNCATION')).toBe(false);
  });

  it('does not flag dialogue tail closing with 」 + (계속)', () => {
    const warnings = validateTranslation({
      sourceText: '「やはり人間はダメ?」'.repeat(20),
      translatedText:
        '「역시 인간은 안 돼?」\n「……그렇지도 않지만……」\n「얼굴, 취향이야?」\n「……뭐, 그럭저럭……」\n「……쿠우」\n\n(계속)',
      chunkCount: null,
    });
    expect(warnings.some((w) => w.code === 'POSSIBLE_TRUNCATION')).toBe(false);
  });

  it('does not flag dialogue ending with closing 」 quote', () => {
    const warnings = validateTranslation({
      sourceText: 'test'.repeat(40),
      translatedText: '그가 웃으며 말했다。「뭐, 어쩌다 보니까」'.repeat(5),
      chunkCount: null,
    });
    expect(warnings.some((w) => w.code === 'POSSIBLE_TRUNCATION')).toBe(false);
  });

  it('uses the Japanese ending to distinguish truncated text from an intentional fragment', () => {
    const lead = '앞부분은 정상적으로 번역한 문장이다. '.repeat(10);
    for (const [sourceEnding, targetEnding] of [
      ['残るはひとりのみ', '남은 사람은 이제 한 명뿐'],
      ['「思い出せな―――」', '“떠올릴 수 없―――”'],
      ['「私には分からないよ」', '“나도 잘 모르겠어”'],
    ]) {
      const warnings = validateTranslation({
        sourceText: `仲間が去った。\n${sourceEnding}`,
        translatedText: `${lead}\n${targetEnding}`,
        chunkCount: null,
      });
      expect(warnings.map(({ code }) => code)).not.toContain('POSSIBLE_TRUNCATION');
    }
  });

  it('flags glossary terms missing from translation', () => {
    const warnings = validateTranslation({
      sourceText: '田中さんが魔法を使った。',
      translatedText: '타나카 씨가 기술을 사용했다.',
      chunkCount: null,
      confirmedTerms: [
        { termJa: '田中', termKo: '타나카' },
        { termJa: '魔法', termKo: '마법' },
      ],
    });
    expect(warnings.some((w) => w.code === 'GLOSSARY_MISMATCH')).toBe(true);
  });

  it('does not flag when glossary terms are present', () => {
    const warnings = validateTranslation({
      sourceText: '田中さんが魔法を使った。',
      translatedText: '타나카 씨가 마법을 사용했다.',
      chunkCount: null,
      confirmedTerms: [
        { termJa: '田中', termKo: '타나카' },
        { termJa: '魔法', termKo: '마법' },
      ],
    });
    expect(warnings.some((w) => w.code === 'GLOSSARY_MISMATCH')).toBe(false);
  });

  it('uses the spaced spelling of a confirmed foreign name in the prompt and quality check', () => {
    const legacy = {
      termJa: 'イサナ＝ゲイホン',
      termKo: '이사나=게이혼',
      category: 'character',
      importance: 4,
    };
    const effective = formatGlossaryNameSpacing(legacy);
    const sourceText = 'イサナ＝ゲイホンに会った。';
    expect(renderChunkActiveReference({ sourceText, confirmedTerms: [effective] })).toContain(
      'イサナ＝ゲイホン → 이사나 게이혼'
    );
    expect(findMissedGlossaryTerms(sourceText, '이사나 게이혼을 만났다.', [effective])).toEqual([]);
    expect(findMissedGlossaryTerms(sourceText, '이사나=게이혼을 만났다.', [effective])).toEqual([
      effective,
    ]);
    expect(legacy.termKo).toBe('이사나=게이혼');
    const equation = { termJa: 'A=B', termKo: 'A=B', category: 'term' };
    expect(formatGlossaryNameSpacing(equation)).toBe(equation);
  });

  it('skips glossary terms not present in source', () => {
    const warnings = validateTranslation({
      sourceText: '田中さんが歩いた。',
      translatedText: '타나카 씨가 걸었다.',
      chunkCount: null,
      confirmedTerms: [{ termJa: '魔法', termKo: '마법' }],
    });
    expect(warnings.some((w) => w.code === 'GLOSSARY_MISMATCH')).toBe(false);
  });
  it('requires an aligned occurrence for a name and ignores legacy skill spellings', () => {
    const place = { termJa: 'アルナ', termKo: '아르나', category: 'place' };
    const source = '雷が走った。\nアルナに着いた。\n雷光が炸裂した。';
    const skill = { termJa: '雷光', termKo: '뇌광', category: 'skill' };
    expect(
      findMissedGlossaryTerms(source, '아르나에 번개가 쳤다.\n도시에 도착했다.\n섬광이 터졌다.', [
        place,
        skill,
      ])
    ).toEqual([place]);
    expect(
      findMissedGlossaryTerms(source, '번개가 쳤다.\n아르나에 도착했다.\n섬광이 터졌다.', [
        place,
        skill,
      ])
    ).toEqual([]);
  });

  it('matches Korean glossary terms whitespace-insensitively and excludes honorifics/1-char kanji', () => {
    const warnings = validateTranslation({
      sourceText: '黒崎一護様は光景を見て笑った。',
      translatedText: '쿠로사키이치고는 광경을 보고 웃었다.',
      chunkCount: null,
      confirmedTerms: [
        { termJa: '黒崎一護', termKo: '쿠로사키 이치고', category: 'character' },
        { termJa: '様', termKo: '님', category: 'honorific' },
        { termJa: '光', termKo: '히카리', category: 'character' },
      ],
    });
    expect(warnings.some((w) => w.code === 'GLOSSARY_MISMATCH')).toBe(false);
  });

  it('accepts legacy spellings and looks up name separators used by the source', () => {
    const confirmedTerms = [
      { termJa: 'レナ＝クレイ', termKo: '레나=클레이', category: 'character' },
    ];
    const draft = {
      sourceText: '「レナ・クレイ、そろそろ行こう」',
      chunkCount: null,
      confirmedTerms,
    };
    expect(validateTranslation({ ...draft, translatedText: '“레나 클레이, 슬슬 가자.”' })).toEqual(
      []
    );
    expect(
      validateTranslation({ ...draft, translatedText: '“레나 클레, 슬슬 가자.”' }).map(
        ({ code }) => code
      )
    ).toContain('GLOSSARY_MISMATCH');
  });

  it('flags duplicate lines across chunk boundaries', () => {
    const warnings = validateTranslation({
      sourceText: 'a'.repeat(200),
      translatedText: 'hello world long line here\nhello world long line here\nother text',
      chunkCount: 2,
    });
    expect(warnings.some((w) => w.code === 'CHUNK_DUPLICATE_LINES')).toBe(true);
  });

  it('does not flag non-duplicate lines', () => {
    const warnings = validateTranslation({
      sourceText: 'a'.repeat(200),
      translatedText: 'first line is here\nsecond line is here\nthird is different',
      chunkCount: 2,
    });
    expect(warnings.some((w) => w.code === 'CHUNK_DUPLICATE_LINES')).toBe(false);
  });

  it('leaves deliberate source repetition intact across chunk separators', () => {
    const source = '何があろうと、ここで最後まで待っていよう。';
    const target = '무슨 일이 있더라도 이 자리에서 끝까지 기다리자.';
    const warning = validateTranslation({
      sourceText: `${source}\n\n${source}`,
      translatedText: `${target}\n\n${target}`,
      chunkCount: 2,
    }).find(({ code }) => code === 'CHUNK_DUPLICATE_LINES');
    expect(warning).toBeUndefined();
  });

  it('skips short lines in chunk duplicate check', () => {
    const warnings = validateTranslation({
      sourceText: 'a'.repeat(200),
      translatedText: 'hi\nhi\nother long enough line of text here',
      chunkCount: 2,
    });
    expect(warnings.some((w) => w.code === 'CHUNK_DUPLICATE_LINES')).toBe(false);
  });

  it('flags leaked Japanese sentence punctuation as info while exempting parenthesized citations', () => {
    const leaked = validateTranslation({
      sourceText: 'こんにちは。世界。',
      translatedText: '안녕하세요、세계입니다。',
      chunkCount: null,
    });
    expect(leaked.find((w) => w.code === 'JAPANESE_PUNCTUATION_LEAK')?.severity).toBe('info');

    const cited = validateTranslation({
      sourceText: '『星屑の記憶（スターダスト・メモリー）』だった。',
      translatedText: '《별의 기억（『星屑の記憶』、スターダスト）》였다.',
      chunkCount: null,
    });
    expect(cited.some((w) => w.code === 'JAPANESE_PUNCTUATION_LEAK')).toBe(false);

    const koreanParenLeak = validateTranslation({
      sourceText: '（待って。）',
      translatedText: '(잠깐만。)',
      chunkCount: null,
    });
    expect(koreanParenLeak.some((w) => w.code === 'JAPANESE_PUNCTUATION_LEAK')).toBe(true);
  });

  it('counts all four Japanese brackets in prose and author notes', () => {
    expect(detectJapanesePunctuationLeaks('「기다려.」 (『待って』)')).toEqual(['「', '」']);
    expect(detectJapanesePunctuationLeaks('(「기다려」라고 하는 待つ)')).toEqual(['「', '」']);
    const warnings = validateTranslation({
      sourceText: '「待って。」',
      translatedText: '“기다려.”',
      prefaceText: '『題名』',
      translatedPreface: '『제목』',
      afterwordText: '「感謝」',
      translatedAfterword: '「고맙습니다.」',
      chunkCount: null,
    });
    expect(warnings).toContainEqual({
      code: 'JAPANESE_PUNCTUATION_LEAK',
      severity: 'info',
      message: 'Found 4 leaked Japanese punctuation character(s): preface 1, afterword 1',
    });
  });

  it('counts all punctuation and exposes at most ten unique 1-based reader positions', () => {
    const body = ['한 줄(『原題（改訂版）』)', '', ...Array(11).fill('이 문장、끝。')].join('\r\n');
    const warning = validateTranslation({
      sourceText: body,
      translatedText: body,
      translatedPreface: '\n「제목」',
      translatedAfterword: '끝。',
      chunkCount: null,
    }).find(({ code }) => code === 'JAPANESE_PUNCTUATION_LEAK')!;
    expect(warning.message).toMatch(/^Found 25 leaked Japanese punctuation character\(s\):/u);
    expect(warningLines(warning.message)).toEqual([
      { section: 'preface', line: 2 },
      ...Array.from({ length: 9 }, (_, index) => ({ section: 'body', line: index + 3 })),
    ]);
  });

  it('reports drift on four aligned lines even if one line uses the confirmed name', () => {
    const term = { termJa: 'ストリゴ', termKo: '스트리고', category: 'character' };
    const sourceText = Array(5).fill('ストリゴが来た。').join('\n');
    const translatedText = ['스트리고가 왔다.', ...Array(4).fill('스트리거가 왔다.')].join('\n');
    expect(findMissedGlossaryLines(sourceText, translatedText, [term])).toEqual([
      { term, lines: [2, 3, 4, 5] },
    ]);
    expect(
      validateTranslation({ sourceText, translatedText, confirmedTerms: [term], chunkCount: null })
    ).toContainEqual(
      expect.objectContaining({
        code: 'GLOSSARY_MISMATCH',
        message: expect.stringContaining('ストリゴ (lines 2, 3, 4, 5)'),
      })
    );
  });

  it('allows pronouns and exactly half of aligned lines using the confirmed name', () => {
    const term = { termJa: 'ストリゴ', termKo: '스트리고' };
    const sourceLines = Array(4).fill('ストリゴが来た。');
    const draftLines = ['스트리고가 왔다.', '스트리고도 갔다.', '그는 달렸다.', '그는 멈췄다.'];
    for (const lineCount of [3, 4]) {
      expect(
        findMissedGlossaryTerms(
          sourceLines.slice(0, lineCount).join('\n'),
          draftLines.slice(0, lineCount).join('\n'),
          [term]
        )
      ).toEqual([]);
    }
    expect(findMissedGlossaryLines(sourceLines.join('\n'), '스트리거가 왔다.', [term])).toEqual([
      { term, lines: [] },
    ]);
  });

  it('flags aligned moderate line compression and sentence drops as non-retryable POSSIBLE_LINE_OMISSION', () => {
    const mediumJa = '深い霧の王都の石畳を足音を殺して駆け抜け、路地裏の角で立ち止まった。';
    const warnings = validateTranslation({
      sourceText: `${mediumJa}\n次の行。`,
      translatedText: '멈춰 섰다.\n다음 줄.',
      chunkCount: null,
    });
    expect(warnings.find((w) => w.code === 'POSSIBLE_LINE_OMISSION')?.severity).toBe('info');
    expect(warnings.some((w) => w.code === 'SEVERE_LINE_OMISSION')).toBe(false);

    const multiSentenceJa =
      '古い門が開いた。冷たい風が吹いた。灯りが消えた。皆が驚いて息をのんだ。';
    const multiWarnings = validateTranslation({
      sourceText: `${multiSentenceJa}\n終わり。`,
      translatedText: '모두가 놀랐다.\n끝.',
      chunkCount: null,
    });
    expect(multiWarnings.some((w) => w.code === 'POSSIBLE_LINE_OMISSION')).toBe(true);

    const exclamatoryJa = '「なっ、まさかお前がここに現れるなんて嘘だろ！？！」';
    const exclamatoryWarnings = validateTranslation({
      sourceText: `${exclamatoryJa}\n終わり。`,
      translatedText: '「뭐, 설마 네가 여기에 나타날 줄이야!?」\n끝.',
      chunkCount: null,
    });
    expect(exclamatoryWarnings.some((w) => w.code === 'POSSIBLE_LINE_OMISSION')).toBe(false);
  });

  it('does not emit length warnings for an empty source', () => {
    const warnings = validateTranslation({
      sourceText: '',
      translatedText: '무언가',
      chunkCount: null,
    });
    expect(warnings.some((w) => w.code === 'SUSPICIOUSLY_LONG')).toBe(false);
    expect(warnings.some((w) => w.code === 'SUSPICIOUSLY_SHORT')).toBe(false);
  });
});
