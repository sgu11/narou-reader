import { describe, expect, it, vi } from 'vitest';
import { repairScriptResidue } from '@/modules/translation/application/repair-script-residue';
import {
  buildResidueRepair,
  inspectResidue,
  residueFragments,
  residueSpans,
} from '@/modules/translation/domain/script-residue';

describe('Japanese script in Korean editions', () => {
  it('locates isolated Han and kana including half-width and supplementary forms', () => {
    expect(residueFragments('그는 劍을 ｶ로 쥐고 ね와 𠮷를 썼다.', '')).toEqual([
      '劍',
      'ｶ',
      'ね',
      '𠮷',
    ]);
    expect(residueFragments('「왜？」 3·1절에는…', '')).toEqual([]);
  });
  it('accepts source-backed parenthetical citations after a Korean reading, including full-width brackets', () => {
    const ja = '神隠しを恐れる。水鏡とよぶ。';
    expect(residueFragments('행방불명(神隠し)을 두려워했다. 물거울 （「水鏡」）이다.', ja)).toEqual(
      []
    );
    expect(residueFragments('행방불명(미번역だ)이 남았다. (神隠し)', ja)).toEqual(['だ', '神隠し']);
    expect(residueFragments('이유(知らない)는 없다.', ja)).toEqual(['知らない']);
  });
  it('accepts source-backed Korean Hanja forms in parenthetical citations', () => {
    const source = {
      body: '動ではなく、戦況を運ぶ静の剣士。\n旧字体を学ぶ。',
      preface: null,
      afterword: null,
    };
    const draft = {
      ...source,
      body: '동(動)이 아니라, 전황을 이끄는 정(靜)의 검사(劍士).\n구자체（舊字體）를 배운다.',
    };
    expect(inspectResidue(source, draft).findings).toEqual([]);
  });
  it('still flags unsupported Hanja, non-contiguous citations, and leaked Japanese', () => {
    const source = '静と剣士。旧の字体。';
    expect(residueFragments('정(靜) 옆에 劍士와 です가 남았다.', source)).toEqual(['劍士', 'です']);
    expect(residueFragments('칼(斧), 구자체(舊字體), 옛(舊の字体).', source)).toEqual([
      '斧',
      '舊字體',
      '舊の字体',
    ]);
    expect(residueFragments('정(靜)과 검사(劍士).', '正と戦士。')).toEqual(['靜', '劍士']);
  });
  it.each([
    ['미리 보기(下見)였다.', '下《・》見《・》だった。', []],
    ['미리 보기(下見)였다.', '下(・)見(・)だった。', []],
    ['마황마(魔黄麻) 계통이다.', '魔黄《まおう》麻《あさ》の系統だ。', []],
    ['비늘인(ウロコビト)이다.', '鱗人《うろこびと》だ。', []],
    ['비늘인(うろこ)이다.', '鱗人《うろこびと》だ。', ['うろこ']],
    ['비늘인(ウロコビト)이다.', 'うろこびとだ。', ['ウロコビト']],
    ['맥(貘)을 봤다.', '獏《ばく》を見た。', []],
    ['용인(容認)했다.', '許容(・・)した。', ['容認']],
    ['설령間に合っていた 해도.', '仮に間に合っていても。', ['間に合っていた']],
    ['막는 것이間に合았다.', '防御が間に合う。', ['間に合']],
  ] as const)(
    'checks flattened reading and emphasis evidence in "%s"',
    (draft, source, expected) => {
      expect(residueFragments(draft, source)).toEqual(expected);
    }
  );
  it('only exempts a quoted single kana with matching source character-shape evidence', () => {
    const source = '口を「へ」の字に曲げた。';
    expect(residueFragments('입이 ‘へ’ 자처럼 휘었다.', source)).toEqual([]);
    expect(residueFragments('입을 ‘へ’자로 구부렸다.', '口をへの字に曲げた。')).toEqual([]);
    expect(residueFragments('입이 ‘一’자로 휘었다.', source)).toEqual(['一']);
    expect(residueFragments('입이 ‘く’자로 휘었다.', source)).toEqual(['く']);
    expect(residueFragments('‘へ’ 자신을 보았다.', source)).toEqual(['へ']);
    expect(residueFragments('입이 ‘へ” 자처럼 휘었다.', source)).toEqual(['へ']);
    expect(residueFragments('입이 ‘へ’ 자처럼 휘었다.', '店へ走った。')).toEqual(['へ']);
  });
  it('requires line alignment for flattened ruby readings and character-shape citations', () => {
    const source = {
      body: '鱗人《うろこびと》だ。\n口をへの字に曲げた。',
      preface: null,
      afterword: null,
    };
    const draft = { ...source, body: '비늘인(ウロコビト)의 입이 ‘へ’자로 휘었다.' };
    expect(inspectResidue(source, draft)).toEqual({
      findings: [{ section: 'body', line: 1, fragments: ['ウロコビト', 'へ'] }],
      repairable: false,
      reason: 'alignment',
    });
  });
  it('preserves a verified shape citation during partial repair', () => {
    const source = { body: '鳥の軌道がへの字に変わった。', preface: null, afterword: null };
    const draft = { ...source, body: '鳥의 궤적이 ‘へ’ 자 모양으로 바뀌었다.' };
    expect(residueSpans(draft.body, source.body)).toEqual([[0, 1]]);
    const repair = buildResidueRepair(source, draft)!;
    expect(repair.apply('[[body:1]] 새의 궤적이 ‘へ’ 자 모양으로 바뀌었다.', 'stop')?.body).toBe(
      '새의 궤적이 ‘へ’ 자 모양으로 바뀌었다.'
    );
    expect(repair.apply('[[body:1]] 새의 궤적이 ‘く’ 자 모양으로 바뀌었다.', 'stop')).toBeNull();
  });
  it('preserves a source-backed mask and independently adopts only valid targeted lines', async () => {
    const source = {
      body: '黒い馬が一頭。\nチャオち〇～るを食べた。\n剣を抜いた。',
      preface: null,
      afterword: null,
    };
    const draft = { ...source, body: '검은 馬 한 마리.\n차오치〇루를 먹었다.\n나는 剣을 뽑았다.' };
    const worker = vi.fn(async () => ({
      translatedText: '[[body:1]] 검은 말 한 마리.\n[[body:3]] 나는 검을 버렸다.',
      finishReason: 'stop',
      modelName: 'deepseek/deepseek-flash',
      provider: 'deepseek-native',
    }));
    const result = await repairScriptResidue(source, draft, worker, undefined, {
      guarded: true,
      confirmedTerms: [],
    });
    expect(worker).toHaveBeenCalledTimes(1);
    expect(result.metadata).toMatchObject({ lines: 2, remainingLines: 1, adopted: true });
    expect(result.edition.body).toBe('검은 말 한 마리.\n차오치〇루를 먹었다.\n나는 剣을 뽑았다.');
    expect(residueFragments('차오치〇루', 'チャオちゅ〜る')).toEqual(['〇']);
  });
  it('makes a single bounded phrase pass after the strict passes leave mixed words', async () => {
    const source = {
      body: '仮に間に合っていても結果は変わらなかった。\n左手甲での防御が間に合う。\n傘を持つ。',
      preface: null,
      afterword: null,
    };
    const draft = {
      ...source,
      body: '설령間に合っていた 해도 결과는 달라지지 않았을 것이다.\r\n왼쪽 팔 보호대로 막는 것이間に合았다.\r\n우산(笠)을 들었다.',
    };
    const revised =
      '[[body:1]] 설령 제때 도착했더라도 결과는 달라지지 않았을 것이다.\n' +
      '[[body:2]] 왼쪽 팔 보호대로 간신히 막을 수 있었다.';
    const reply = (translatedText: string) => ({
      translatedText,
      finishReason: 'stop',
      modelName: 'fixture',
      provider: 'cpa',
    });
    const worker = vi.fn(async () => reply('[[body:2]] 왼쪽 팔 보호대로 막는 것이間に合았다.'));
    const reviewer = vi
      .fn()
      .mockResolvedValueOnce(reply(revised))
      .mockResolvedValueOnce(reply(revised))
      .mockResolvedValueOnce(reply('[[body:3]] 우산(笠)을 들었다.'));
    const result = await repairScriptResidue(source, draft, worker, reviewer, {
      guarded: true,
      confirmedTerms: [{ termJa: '左手甲', termKo: '팔 보호대' }],
    });
    expect(worker).toHaveBeenCalledTimes(1);
    expect(reviewer).toHaveBeenCalledTimes(3);
    expect(reviewer.mock.calls[1][0].repairInstructions).toContain('막는 것이間に合았다');
    expect(result.edition.body).toBe(
      '설령 제때 도착했더라도 결과는 달라지지 않았을 것이다.\r\n' +
        '왼쪽 팔 보호대로 간신히 막을 수 있었다.\r\n우산(笠)을 들었다.'
    );
    expect(result.findings).toEqual([{ section: 'body', line: 3, fragments: ['笠'] }]);
    expect(result.metadata.phraseFallback).toEqual({ adoptedLines: 2 });
  });
  it('reviews localized meaning and permits a natural rewrite of the aligned line', () => {
    const source = {
      body: '彼は不満気に口をへの字に曲げた。\nお茶の淹れ方が見事だった。',
      preface: null,
      afterword: null,
    };
    const draft = {
      ...source,
      body: '　그는 불만스럽게 입을 ‘一’자로 휘었다.\n그의 다기(茶技)는 훌륭했다.',
    };
    const plan = buildResidueRepair(source, draft, {
      findings: inspectResidue(source, draft, { scope: 'review' }).findings,
      confirmedTerms: [],
      mode: 'review',
    })!;
    expect(plan.request.repairInstructions).toContain('Use adjacent lines to resolve the context');
    expect(
      plan.apply(
        '[[body:1]] 　못마땅한 듯 그는 입꼬리를 아래로 내렸다.\n[[body:2]] 그가 차를 우리는 솜씨는 훌륭했다.',
        'stop'
      )?.body
    ).toBe('　못마땅한 듯 그는 입꼬리를 아래로 내렸다.\n그가 차를 우리는 솜씨는 훌륭했다.');
    expect(plan.apply('[[body:1]] 　그는 입을 ‘へ’ 자 모양으로 구부렸다.', 'stop')?.body).toBe(
      '　그는 입을 ‘へ’ 자 모양으로 구부렸다.\n그의 다기(茶技)는 훌륭했다.'
    );
    const rejected = vi.fn();
    expect(plan.apply('[[body:1]] 그는 입꼬리를 내렸다.', 'stop', rejected)).toBeNull();
    expect(rejected).toHaveBeenCalledWith({ key: '[[body:1]]', reason: 'edit_scope' });
    expect(plan.apply('[[body:1]] 　그는 입을 ‘く’ 자 모양으로 구부렸다.', 'stop')).toBeNull();
    expect(plan.apply('[[body:2]] 차.', 'stop')).toBeNull();
  });
  it('protects a name only on the corresponding source line', () => {
    const source = {
      body: '刹那、雷（いかずち）が走った。\nアルナで炸裂し、剣も揺れた。',
      preface: null,
      afterword: null,
    };
    const draft = {
      ...source,
      body: '찰나, 아르나(アルナ)가 달렸다.\n아르나에서 폭발해 剣도 흔들렸다.',
    };
    const plan = buildResidueRepair(source, draft, {
      findings: inspectResidue(source, draft).findings,
      confirmedTerms: [{ termJa: 'アルナ', termKo: '아르나', category: 'place' }],
      mode: 'review',
    })!;
    const evidence = JSON.parse(plan.request.repairInstructions.split('Source evidence:\n')[1]);
    expect(evidence.map((row: { confirmed: string[][] }) => row.confirmed)).toEqual([
      [],
      [['アルナ', '아르나']],
    ]);
    const rejected = vi.fn();
    expect(
      plan.apply(
        '[[body:1]] 찰나, 번개가 번쩍였다.\n[[body:2]] 폭발해 검도 흔들렸다.',
        'stop',
        rejected
      )?.body
    ).toBe('찰나, 번개가 번쩍였다.\n아르나에서 폭발해 剣도 흔들렸다.');
    expect(rejected).toHaveBeenCalledWith({ key: '[[body:2]]', reason: 'glossary' });
  });
  it('rejects changes outside the phrase and removal of a confirmed spelling inside it', () => {
    const source = {
      body: '彼は特製の剣を引き抜くのが間に合った。',
      preface: null,
      afterword: null,
    };
    const draft = { ...source, body: '그는 특제검을 뽑는 것이間に合았다.' };
    const plan = buildResidueRepair(source, draft, {
      findings: inspectResidue(source, draft).findings,
      mode: 'phrase',
      confirmedTerms: [{ termJa: '特製の剣', termKo: '뽑는' }],
    })!;
    expect(plan.apply('[[body:1]] 그녀는 특제검을 뽑는 데 성공했다.', 'stop')).toBeNull();
    expect(plan.apply('[[body:1]] 그는 특제검을 간신히 뽑았다.', 'stop')).toBeNull();
    expect(plan.apply('[[body:1]] 그는 특제검을 뽑는 데 성공했다.', 'stop')?.body).toBe(
      '그는 특제검을 뽑는 데 성공했다.'
    );
  });

  it('lets contextual review rewrite an ordinary term when the source supports it', () => {
    const source = { body: '刹那、雷（いかずち）が走った。', preface: null, afterword: null };
    const draft = { ...source, body: '찰나가 되는 때에 뇌광(雷光)이 달렸다.' };
    const plan = buildResidueRepair(source, draft, {
      findings: inspectResidue(source, draft).findings,
      confirmedTerms: [{ termJa: '刹那', termKo: '찰나가 되는 때', category: 'term' }],
      mode: 'review',
    })!;
    const [evidence] = JSON.parse(plan.request.repairInstructions.split('Source evidence:\n')[1]);
    expect(evidence.confirmed).toEqual([]);
    expect(plan.request.repairInstructions).not.toContain('찰나가 되는 때');
    expect(plan.apply('[[body:1]] 찰나, 번개가 번쩍였다.', 'stop')?.body).toBe(
      '찰나, 번개가 번쩍였다.'
    );
  });
  it('splices only matching IDs; preserves CRLF, blank lines, spaces and untouched notes exactly', () => {
    const source = { body: '前\n\n剣を抜く\n終', preface: '空', afterword: '後' };
    const draft = {
      body: '앞  \r\n\r\n나는 剣을 뽑았다.\r\n끝 ',
      preface: '하늘',
      afterword: '후기  ',
    };
    const plan = buildResidueRepair(source, draft)!;
    expect(plan.request.sourceText).toBe('[[body:3]] 나는 剣을 뽑았다.');
    expect(plan.apply('[[body:3]] 나는 검을 뽑았다.', 'stop')).toEqual({
      ...draft,
      body: '앞  \r\n\r\n나는 검을 뽑았다.\r\n끝 ',
    });
    for (const invalid of [
      '[[body:1]] 나는 검을 뽑았다.',
      '[[body:3]] 나는 검(剣)을 뽑았다.',
      '[[body:3]] 끝이다.',
      '[[body:3]] 나는 劍을 뽑았다.',
      '[[body:3]] 나는 검을 뽑았다.\n추가',
    ])
      expect(plan.apply(invalid, 'stop')).toBeNull();
  });
  it('detects author notes and never patches unaligned, missing or oversized source/draft pairs', () => {
    const source = { body: '本文', preface: '前', afterword: '感謝' };
    const draft = { body: '본문', preface: '머리말', afterword: '모두에게 感謝.' };
    expect(inspectResidue(source, draft).findings).toEqual([
      { section: 'afterword', line: 1, fragments: ['感謝'] },
    ]);
    expect(
      buildResidueRepair(source, draft)!.apply('[[afterword:1]] 모두에게 감사를.', 'stop')
    ).toEqual({
      ...draft,
      afterword: '모두에게 감사를.',
    });
    expect(inspectResidue({ ...source, afterword: '一\n二' }, draft).reason).toBe('alignment');
    expect(inspectResidue({ ...source, afterword: null }, draft).reason).toBe('alignment');
    expect(inspectResidue(source, { ...draft, body: null }).reason).toBe('alignment');
    expect(inspectResidue({ ...source, afterword: '字'.repeat(13000) }, draft).reason).toBe(
      'size_limit'
    );
  });
  it('requires Korean in place of each fragment and keeps both ends of the line intact', () => {
    const source = { body: '黒い馬が一頭。', preface: null, afterword: null };
    const draft = { ...source, body: '검은 馬 한 마리.' };
    const plan = buildResidueRepair(source, draft)!;
    expect(plan.apply('[[body:1]] 검은 말 한 마리.', 'completed')?.body).toBe('검은 말 한 마리.');
    for (const invalid of [
      '검은 한 마리.',
      '검은… 한 마리.',
      '검은 한 마리. 그는 사라졌다.',
      '(검은 말 한 마리.)',
      '검은 (말) 한 마리.',
    ])
      expect(plan.apply('[[body:1]] ' + invalid, 'stop')).toBeNull();
    const two = buildResidueRepair(source, { ...draft, body: '검은 馬 한 마리가 山에 있다.' })!;
    expect(two.apply('[[body:1]] 검은 말 한 마리가 에 있다.', 'stop')).toBeNull();
    expect(two.apply('[[body:1]] 검은 말 한 마리가 산에 있다.', 'stop')).toBeTruthy();
  });
  it.each([
    ['검은 馬가 달렸다.', '검은 말이 달렸다.', '검은 말가 달렸다.'],
    ['작은 鳥이 날았다.', '작은 새가 날았다.', '작은 새이 날았다.'],
    ['그는 山를 봤다.', '그는 산을 봤다.', '그는 산를 봤다.'],
    ['그는 海을 봤다.', '그는 바다를 봤다.', '그는 바다을 봤다.'],
    ['검은 馬는 달렸다.', '검은 말은 달렸다.', '검은 말는 달렸다.'],
    ['작은 鳥은 날았다.', '작은 새는 날았다.', '작은 새은 날았다.'],
    ['그는 山와 마주했다.', '그는 산과 마주했다.', '그는 산와 마주했다.'],
    ['그는 海과 마주했다.', '그는 바다와 마주했다.', '그는 바다과 마주했다.'],
    ['그는 山로 갔다.', '그는 산으로 갔다.', '그는 산로 갔다.'],
    ['그는 海으로 갔다.', '그는 바다로 갔다.', '그는 바다으로 갔다.'],
    ['그는 馬으로 달렸다.', '그는 말로 달렸다.', '그는 말으로 달렸다.'],
    ['그는 山로부터 왔다.', '그는 산으로부터 왔다.', '그는 산로부터 왔다.'],
    ['검은 馬가 山를 넘었다.', '검은 말이 산을 넘었다.', '검은 말이 산를 넘었다.'],
  ])('validates the attached postpositions in "%s"', (original, valid, invalid) => {
    const source = { body: '馬と鳥と山と海', preface: null, afterword: null };
    const plan = buildResidueRepair(source, { ...source, body: original })!;
    expect(plan.apply('[[body:1]] ' + valid, 'stop')?.body).toBe(valid);
    expect(plan.apply('[[body:1]] ' + invalid, 'stop')).toBeNull();
  });
  it.each([
    ['검은 馬가 달렸다.', '검은 말은 달렸다.'],
    ['검은 馬가 달렸다.', '검은 말 이 달렸다.'],
    ['검은 馬가 달렸다.', '검은 말이 뛰었다.'],
    ['검은 馬가 달렸다.', '검은 말이  달렸다.'],
    ['검은 馬 가 달렸다.', '검은 말 이 달렸다.'],
    ['그것은 馬이다.', '그것은 말가다.'],
  ])(
    'rejects changes to the particle family, spacing or other words in "%s"',
    (original, invalid) => {
      const source = { body: '馬', preface: null, afterword: null };
      const plan = buildResidueRepair(source, { ...source, body: original })!;
      expect(plan.apply('[[body:1]] ' + invalid, 'stop')).toBeNull();
    }
  );
  it.each([
    ['第三를 열었다.', '제3을 열었다.', '제3를 열었다.'],
    ['第3를 열었다.', '제3을 열었다.', '제3를 열었다.'],
    ['第1으로 향했다.', '제1로 향했다.', '제1으로 향했다.'],
    ['第2을 고랐다.', '제2를 고랐다.', '제2을 고랐다.'],
    ['ランクA을 달성했다.', '랭크 A를 달성했다.', '랭크 A을 달성했다.'],
    ['ランクL으로 승급했다.', '랭크 L로 승급했다.', '랭크 L으로 승급했다.'],
    ['ランクM가 등장했다.', '랭크 M이 등장했다.', '랭크 M가 등장했다.'],
    ["'刀'를 뽑았다.", "'칼'을 뽑았다.", "'칼'를 뽑았다."],
    ['「鳥」을 보았다.', '「새」를 보았다.', '「새」을 보았다.'],
    ['그는 剣와는 달리 멈췄다.', '그는 검과는 달리 멈췄다.', '그는 검와는 달리 멈췄다.'],
    ['그는 海과도 싸웠다.', '그는 바다와도 싸웠다.', '그는 바다과도 싸웠다.'],
    ['健야, 여기야!', '켄아, 여기야!', '켄야, 여기야!'],
    ['太郎아, 여기야!', '타로야, 여기야!', '타로아, 여기야!'],
    ['그는 剣랑 함께였다.', '그는 검이랑 함께였다.', '그는 검랑 함께였다.'],
    ['그는 子供랑 놀았다.', '그는 아이랑 놀았다.', '그는 아이라 놀았다.'],
    ['그는 子供나 만나자.', '그는 아이나 만나자.', '그는 아이를 만나자.'],
    ['그는 海이나 찾았다.', '그는 바다나 찾았다.', '그는 바다이나 찾았다.'],
    ['그는 ランク을 확인했다.', '그는 랭크 rank을 확인했다.', '그는 랭크 rank가 확인했다.'],
    ['그는 ランク를 확인했다.', '그는 랭크 rank를 확인했다.', '그는 랭크 rank은 확인했다.'],
    ['그것은 刀다.', '그것은 칼이다.', '그것은 칼다.'],
    ['그것은 鳥다.', '그것은 새다.', '그것은 새가.'],
    ['그는 剣라고 불렀다.', '그는 검이라고 불렀다.', '그는 검라고 불렀다.'],
    ['그는 鳥이라고 불렀다.', '그는 새라고 불렀다.', '그는 새을 불렀다.'],
  ])(
    'validates extended postpositions, digits, Latin, and quotes in "%s"',
    (original, valid, invalid) => {
      const source = {
        body: '第1 第2 第3 ランクA ランクL ランクM 刀 鳥 剣 海 健 太郎 子供',
        preface: null,
        afterword: null,
      };
      const plan = buildResidueRepair(source, { ...source, body: original })!;
      expect(plan.apply('[[body:1]] ' + valid, 'stop')?.body).toBe(valid);
      expect(plan.apply('[[body:1]] ' + invalid, 'stop')).toBeNull();
    }
  );
  it('handles repeated short inter-span context via backtracking without splitting mid-replacement', () => {
    const source = { body: '正義の魔法の剣を握った。', preface: null, afterword: null };
    const draft = { ...source, body: '魔法의 剣을 잡았다.' };
    const plan = buildResidueRepair(source, draft)!;
    expect(plan.apply('[[body:1]] 정의의 마법의 검을 잡았다.', 'stop')?.body).toBe(
      '정의의 마법의 검을 잡았다.'
    );
  });
  it('accepts lines with 70 unambiguous residue spans in linear time without hitting backtrack cap', () => {
    const count = 70;
    const source = { body: '剣'.repeat(count), preface: null, afterword: null };
    const draftBody = Array.from({ length: count }, (_, i) => `(${i})剣`).join(' ');
    const fixedBody = Array.from({ length: count }, (_, i) => `(${i})검`).join(' ');
    const plan = buildResidueRepair(source, { ...source, body: draftBody })!;
    expect(plan.apply('[[body:1]] ' + fixedBody, 'stop')?.body).toBe(fixedBody);
  });
  it('returns exact residue offsets excluding source-backed parenthetical citations', () => {
    const line = '검(剣)과 剣을 봤다.';
    const spans = residueSpans(line, '剣と剣を見た。');
    expect(spans).toEqual([[6, 7]]);
    expect(line.slice(spans[0][0], spans[0][1])).toBe('剣');
  });
});
