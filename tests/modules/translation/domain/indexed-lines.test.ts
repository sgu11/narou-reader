import { describe, expect, it } from 'vitest';
import {
  applyIndexedLinePatches,
  cleanupAuthorNoteBrackets,
  cleanupBodyBrackets,
  cleanupJapanesePunctuation,
  decodeIndexedLines,
  encodeIndexedLines,
} from '@/modules/translation/domain/indexed-lines';

describe('indexed non-blank line anchoring', () => {
  it('strips blank lines during encoding and restores exact blank lines and indentation on decode', () => {
    const source = '一行目。\n\n　【ステータス】\n　名前：ハルト\n\n三行目。';
    const enc = encodeIndexedLines(source);

    expect(enc.nonBlankIndices).toEqual([0, 2, 3, 5]);
    expect(enc.encodedText).toBe(
      '[1] 一行目。\n[2] 　【ステータス】\n[3] 　名前：ハルト\n[4] 三行目。'
    );

    const modelOutput = '[1] 첫 번째 줄.\n[2] 【스테이터스】\n[3] 이름: 하루토\n[4] 세 번째 줄.';
    const dec = decodeIndexedLines(modelOutput, enc, source);

    expect(dec.exactIdMatch).toBe(true);
    expect(dec.usedFallback).toBe(false);
    expect(dec.missingIds).toEqual([]);
    expect(dec.text).toBe('첫 번째 줄.\n\n　【스테이터스】\n　이름: 하루토\n\n세 번째 줄.');
  });

  it('trims trailing fullwidth padding while retaining source indents, blank lines, and interior spaces', () => {
    const source = '　第一行\n　\n　　二行目\n三行目';
    const output = '[1] 첫　줄　　\r\n[2] 　둘째 줄　 　\r\n[3] 셋째 줄　';
    const decoded = decodeIndexedLines(output, encodeIndexedLines(source), source);

    expect(decoded.exactIdMatch).toBe(true);
    expect(decoded.text).toBe('　첫　줄\n　\n　　둘째 줄 \n셋째 줄');
  });

  it('removes trailing fullwidth padding on raw fallback without trimming leading spaces', () => {
    const source = '　第一行\n\n第二行';
    const decoded = decodeIndexedLines(
      '　첫 줄　\r\n　\r\n둘째 줄　',
      encodeIndexedLines(source),
      source
    );

    expect(decoded.usedFallback).toBe(true);
    expect(decoded.text).toBe('　첫 줄\n\n둘째 줄');
  });

  it('strips markdown fences and rejoins soft-wrapped continuation lines', () => {
    const source = '一\n\n二';
    const enc = encodeIndexedLines(source);
    const dec = decodeIndexedLines(
      '```\n[1] 첫 줄 앞부분\n이어진 뒷부분\n[2] 둘째 줄\n```',
      enc,
      source
    );

    expect(dec.exactIdMatch).toBe(true);
    expect(dec.text).toBe('첫 줄 앞부분 이어진 뒷부분\n\n둘째 줄');
  });

  it('reports missing IDs when 1-2 lines drop while preserving surrounding structure', () => {
    const source = '一\n\n二\n三\n四';
    const enc = encodeIndexedLines(source);
    const dec = decodeIndexedLines('[1] 하나\n[2] 둘\n[4] 넷', enc, source);

    expect(dec.usedFallback).toBe(false);
    expect(dec.exactIdMatch).toBe(false);
    expect(dec.missingIds).toEqual([3]);
    expect(dec.text).toBe('하나\n\n둘\n\n넷');
  });

  it('falls back gracefully to raw newline normalization when fewer than half of IDs appear', () => {
    const source = '一\n\n二\n三';
    const enc = encodeIndexedLines(source);
    const dec = decodeIndexedLines('하나\n\n둘\n셋', enc, source);

    expect(dec.usedFallback).toBe(true);
    expect(dec.text).toBe('하나\n\n둘\n셋');
  });

  it('splices surgical missing-line patches without modifying unaffected lines', () => {
    const source = '一\n\n二\n『魔法図鑑』という本を読んだ。\n四';
    const partial = '「하나」\n\n둘\n\n넷';
    const patched = applyIndexedLinePatches(
      partial,
      source,
      '[3] 『마법 도감』이라는 책을 읽었다。　　',
      [3]
    );

    expect(patched).toBe('「하나」\n\n둘\n《마법 도감》이라는 책을 읽었다.\n넷');
  });

  it('rejects incomplete surgical patches', () => {
    const source = '一\n二\n三\n四';
    expect(applyIndexedLinePatches('하나\n\n\n넷', source, '[2] 둘', [2, 3])).toBeNull();
  });

  it('restores fullwidth indentation when model prefixes ASCII spaces or shortens fullwidth indent', () => {
    const source = '　　名前：ハルト\n　　称号：剣聖\n　　等級：S';
    const enc = encodeIndexedLines(source);
    const dec = decodeIndexedLines(
      '[1]   이름: 하루토\n[2] 　칭호: 검성\n[3]  　등급: S',
      enc,
      source
    );

    expect(dec.exactIdMatch).toBe(true);
    expect(dec.text).toBe('　　이름: 하루토\n　　칭호: 검성\n　　등급: S');
  });

  it('strips bare empty [1] tags on fallback so literal [1] never leaks as translation', () => {
    const source = '一行目。';
    const enc = encodeIndexedLines(source);
    const dec = decodeIndexedLines('[1]', enc, source);

    expect(dec.usedFallback).toBe(true);
    expect(dec.text).toBe('');
  });

  it('falls back instead of duplicating lines when soft-wrap merges a missing line', () => {
    const source = '一\n二';
    const enc = encodeIndexedLines(source);
    const dec = decodeIndexedLines('[1] 하나\n둘', enc, source);

    expect(dec.usedFallback).toBe(true);
    expect(dec.missingIds).toEqual([]);
    expect(dec.text).toBe('하나\n둘');
  });

  it('does not let an empty [k] hide a valid later [k] and flags duplicate/empty tags as non-exact', () => {
    const source = '一\n二';
    const enc = encodeIndexedLines(source);
    const decEmptyFirst = decodeIndexedLines('[1]\n[1] 하나\n[2] 둘', enc, source);
    expect(decEmptyFirst.usedFallback).toBe(false);
    expect(decEmptyFirst.exactIdMatch).toBe(false);
    expect(decEmptyFirst.missingIds).toEqual([]);
    expect(decEmptyFirst.text).toBe('하나\n둘');

    const decDuplicate = decodeIndexedLines('[1] 하나\n[1] 또하나\n[2] 둘', enc, source);
    expect(decDuplicate.exactIdMatch).toBe(false);
    expect(decDuplicate.text).toBe('하나\n둘');
  });
});

describe('cleanupJapanesePunctuation', () => {
  it('replaces leaked Japanese periods and commas outside Japanese-script citations while keeping URLs and numbers intact', () => {
    const input =
      '하루카는 열쇠를 찾았다、그리고 웃었다。별의 기억（星屑の記憶、原文。）은 남았다。(잠깐만。)（그만。） https://example。jp/a 3。14 1、000';
    expect(cleanupJapanesePunctuation(input)).toBe(
      '하루카는 열쇠를 찾았다, 그리고 웃었다. 별의 기억（星屑の記憶、原文。）은 남았다. (잠깐만.)（그만.） https://example.jp/a 3.14 1,000'
    );
  });

  it('normalizes matching straight and curly double quotes around balanced corner brackets', () => {
    const input = '"「―――」" “「A/D――――――」”\r\n"『게록게록……。』" 「대화」';
    const expected = '“‘―――’” “‘A/D――――――’”\r\n“‘게록게록…….’” 「대화」';
    expect(cleanupJapanesePunctuation(input)).toBe(expected);
    expect(cleanupJapanesePunctuation(expected)).toBe(expected);
  });

  it('preserves citations, cross-line pairs and mismatched delimiters', () => {
    const input = '외전（"「原題（改訂版）」"） “「제목』” "「첫 줄\n다음 줄」"';
    expect(cleanupJapanesePunctuation(input)).toBe(input);
  });

  it('distinguishes inline labels and book titles from speech and verbatim citations', () => {
    const input = [
      '새 스킬은 「예지」. 전에 봤던 「치유」가 떠올랐다.',
      '우선 「예지」를 배웠다. 「마법 도감」이라는 책을 펼쳤다.',
      '『왕국 지도』 시리즈는 유명하다. 《오래된 지도》도 읽었다.',
      '「가 보자」라고 외쳤다. 책 제목은 《예언》(『予言』)이다.',
      '그가 「カ」자로 적고 「이어서\n말했다.」',
    ].join('\r\n');
    const cleaned = [
      '새 스킬은 ‘예지’. 전에 봤던 ‘치유’가 떠올랐다.',
      '우선 ‘예지’를 배웠다. 《마법 도감》이라는 책을 펼쳤다.',
      '《왕국 지도》 시리즈는 유명하다. 《오래된 지도》도 읽었다.',
      '「가 보자」라고 외쳤다. 책 제목은 《예언》(『予言』)이다.',
      '그가 「カ」자로 적고 「이어서\n말했다.」',
    ].join('\r\n');
    expect(cleanupJapanesePunctuation(input)).toBe(cleaned);
    expect(cleanupJapanesePunctuation(cleaned)).toBe(cleaned);
  });
});

describe('cleanupBodyBrackets', () => {
  it('normalizes dialogue and title quotes while preserving citations, glyphs and line breaks', () => {
    const input =
      '『별칭』\r\n\r\n「『외전』을 읽었다.」 외전(『原題』) 「カ」자로 썼다.\r「이어진\n대사」';
    const expected =
      '‘별칭’\r\n\r\n“‘외전’을 읽었다.” 외전(『原題』) 「カ」자로 썼다.\r「이어진\n대사」';
    expect(cleanupBodyBrackets(input)).toBe(expected);
    expect(cleanupBodyBrackets(expected)).toBe(expected);
  });
});

describe('cleanupAuthorNoteBrackets', () => {
  it('uses single quotes for balanced titles, including nested pairs, without changing separators', () => {
    const original = '　「마녀와 용병」을 읽어 주세요.\r\n\r\n『작품 속 「한 장면」』과 「후기」';
    const cleaned = '　‘마녀와 용병’을 읽어 주세요.\r\n\r\n‘작품 속 ‘한 장면’’과 ‘후기’';

    expect(cleanupAuthorNoteBrackets(original)).toBe(cleaned);
    expect(cleanupAuthorNoteBrackets(cleaned)).toBe(cleaned);
  });

  it('preserves Japanese citations and still normalizes surrounding and Korean-parenthetical titles', () => {
    const text = '「마녀와 용병(『魔女と傭兵』)」 （『原題（改訂版）』） (「후기」)';
    expect(cleanupAuthorNoteBrackets(text)).toBe(
      '‘마녀와 용병(『魔女と傭兵』)’ （『原題（改訂版）』） (‘후기’)'
    );
  });

  it('distinguishes nested Japanese citations from the surrounding Korean parenthetical', () => {
    const text = '（「후기」와 (『原題』)）';
    expect(cleanupAuthorNoteBrackets(text)).toBe('（‘후기’와 (『原題』)）');
  });

  it('keeps incomplete, empty, crossed, and cross-line pairs as received', () => {
    const text = '닫힘」 「겉『속」끝』 다음은 「제목」\n『열림 「안쪽」\n다음 줄』 「」';
    expect(cleanupAuthorNoteBrackets(text)).toBe(
      '닫힘」 「겉『속」끝』 다음은 ‘제목’\n『열림 「안쪽」\n다음 줄』 「」'
    );
  });

  it('keeps Japanese punctuation inside nested citations', () => {
    const text = '외전(『原題（改訂版）。』)이다。';
    expect(cleanupJapanesePunctuation(text)).toBe('외전(『原題（改訂版）。』)이다.');
  });
});
