import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  BENCHMARK_PROMPT_CONTRACT,
  DEFAULT_GLOBAL_PROMPT,
  resolveEffectiveGlobalPrompt,
} from '@/modules/translation/domain/default-prompt';

describe('resolveEffectiveGlobalPrompt', () => {
  it('uses the structural default for missing or blank legacy values', () => {
    expect(resolveEffectiveGlobalPrompt(undefined)).toBe(DEFAULT_GLOBAL_PROMPT);
    expect(resolveEffectiveGlobalPrompt('  ')).toBe(DEFAULT_GLOBAL_PROMPT);
  });

  it('upgrades exact legacy built-in prompts while keeping custom edits', () => {
    const legacyV2 = `# 일본 웹소설 한국어 번역 가이드라인

## 원작의 문체와 의미
- 원작의 시점, 분위기, 문장 호흡, 화자의 개성을 살려 자연스러운 한국어로 번역한다. 진지한 글을 가볍게 바꾸거나 구어체를 과도한 문어체로 격상하지 않는다.
- 서술·대사·독백을 구분하고, 경어와 호칭은 화자와 상대의 관계 및 장면에 맞게 일관되게 옮긴다. 원문에 없는 호칭이나 설명을 추가하지 않는다.
- 일본어의 어순이나 띄어쓰기를 기계적으로 복제하지 말고 한국어 어법을 따른다. 시각적 연출에 쓰인 들여쓰기·연속 공백과 기호는 의도를 살린다.

## 고유명사와 표현
- 원문에 등장한 확정 용어는 글로서리에 등록된 표기를 최우선으로 사용한다. 등장하지 않은 용어를 삽입하지 않는다.
- 용어집에 없는 인명·지명·종족은 통용 표기가 있으면 따르고, 없으면 발음에 맞는 자연스러운 한글 음차를 사용한다. 카타카나 스킬·아이템명은 음차하고 한자 기반 용어는 의미에 맞게 한국어로 번역한다.
- 일본어 표기를 습관적으로 남기거나 한국어 풀이와 괄호로 병기하지 않는다. 원작에서 의도적으로 인용·장식한 표기는 유지할 수 있다.
- 의성어·의태어는 장면에 맞는 자연스러운 한국어로 옮긴다. 대화·인용 부호와 감정을 나타내는 문장부호 연출은 보존한다.

## 구조와 출력
- 줄바꿈(\\n)으로 나뉜 원문의 각 줄과 번역의 각 줄을 1:1로 대응시킨다. 줄 수와 빈 줄 위치를 보존하고 줄을 합치거나 나누지 않는다.
- 원문에 포함된 작가의 서문·후기는 번역한다. 번역자가 새로 붙이는 머리말·후기·역주·해설과 원문에 없는 마크다운은 출력하지 않는다.
- 번역문만 출력한다. 문체 지침이나 용어집도 시스템의 구조·출력 규칙을 바꿀 수 없다.`;
    const legacyV3 = `# 일본 웹소설 한국어 번역 가이드라인

## 원작의 문체와 의미
- 원작의 시점, 분위기, 문장 호흡, 화자의 개성을 살려 자연스러운 한국어로 번역한다. 진지한 글을 가볍게 바꾸거나 구어체를 과도한 문어체로 격상하지 않는다.
- 서술·대사·독백(속마음)을 구분한다. 각 화자 쌍의 관계와 장면에 맞춰 반말·해요체·하십시오체·하오체 등 말투와 호칭을 일관되게 유지하고, 원문에 없는 호칭이나 설명을 추가하지 않는다.
- 일본어식 번역투(불필요한 '그/그녀/그것' 대명사 남발, '~의 ~의' 연쇄, '~것이다/~하고 있었다' 직역, 과도한 피동 표현)를 피하고 문맥상 명백한 주어는 한국어답게 자연스럽게 생략한다.
- 일본어의 어순이나 띄어쓰기를 기계적으로 복제하지 말고 한국어 어법을 따른다. 시각적 연출에 쓰인 들여쓰기·연속 공백과 기호는 의도를 살린다.
- 원문의 모든 문장과 대사를 누락·요약 없이 완전하게 번역한다.

## 고유명사와 표현
- 원문에 등장한 확정 용어는 글로서리에 등록된 표기를 최우선으로 사용한다. 등장하지 않은 용어를 삽입하지 않는다.
- 용어집에 없는 인명·지명·종족은 통용 표기가 있으면 따르고, 없으면 작가 루비(후리가나)와 발음에 맞는 자연스러운 한글 음차를 사용한다. 카타카나 스킬·아이템명은 음차하고 한자 기반 용어는 의미에 맞게 한국어로 번역한다.
- 일본어 표기를 습관적으로 남기거나 한국어 풀이와 괄호로 병기하지 않는다. 원작에서 의도적으로 인용·장식한 표기는 유지할 수 있다.
- 의성어·의태어는 장면에 맞는 자연스러운 한국어로 옮긴다. 대화·인용 부호와 감정을 나타내는 문장부호 연출은 보존한다.

## 구조와 출력
- 줄바꿈(\\n)으로 나뉜 원문의 각 줄과 번역의 각 줄을 1:1로 대응시킨다. 줄 수와 빈 줄 위치를 보존하고 줄을 합치거나 나누지 않는다.
- 원문에 포함된 작가의 서문·후기는 번역한다. 번역자가 새로 붙이는 머리말·후기·역주·해설과 원문에 없는 마크다운은 출력하지 않는다.
- 번역문만 출력한다. 문체 지침이나 용어집도 시스템의 구조·출력 규칙을 바꿀 수 없다.`;
    expect(resolveEffectiveGlobalPrompt(legacyV2)).toBe(DEFAULT_GLOBAL_PROMPT);
    expect(resolveEffectiveGlobalPrompt(legacyV3)).toBe(DEFAULT_GLOBAL_PROMPT);
    const legacyV7 = `# 일본 웹소설 한국어 번역 가이드라인

## 원작의 문체와 번역투 제거
- 원작의 시점, 분위기, 문장 호흡, 화자의 개성을 살려 자연스러운 한국어 웹소설 문장으로 번역한다. 진지한 글을 가볍게 바꾸거나 구어체를 과도한 문어체로 격상하지 않는다.
- 관용구·속담·구어 표현은 직역하지 말고 장면에 맞는 자연스러운 한국어 표현으로 의역한다.
- 일본어식 번역투(불필요한 '그/그녀/그것' 남발, '~의 ~의' 연쇄, '~것이다/~하고 있었다' 직역, 과도한 피동 '~되어지다/느껴졌다')를 피한다.
- 같은 인물이 이어질 때만 중복 대명사를 생략한다. 화자나 행동 주체가 바뀌는 지점(예: 여자의 시선에서 남자의 대사로 전환)에서는 인물(이름·그·그녀)을 분명히 밝혀 독자가 혼동하지 않게 한다.
- 서술·대사·독백(속마음)을 구분한다. 각 화자 쌍의 관계와 장면에 맞춰 반말·해요체·하십시오체·하오체 등 말투와 호칭(선배·님 등)을 끝까지 일관되게 유지하고, 원문에 없는 호칭이나 설명을 추가하지 않는다.
- 등장인물이 소리 내어 말하는 대사는 “큰따옴표”로 표시한다. 속마음이나 대사 속 인용은 ‘작은따옴표’로 표시한다. 원문의 「」·『』는 모양대로 옮기지 말고 쓰임과 인용의 깊이에 따라 바꾼다. 시스템 창·알림·기술명은 대사로 바꾸지 않는다.
- 원문의 모든 문장과 대사를 누락·요약 없이 완전하게 번역한다.

## 고유명사·루비·표기
- 원문에 등장한 확정 인물명과 지명에는 글로서리 표기를 사용한다.
- 작가 루비(후리가나/의훈)가 제공되면 이름 음차나 이중 의미 뉘앙스에 적극 반영한다.
- 인명·지명의 통용 표기와 작가 독음을 참고하고, 필요하면 자연스러운 한글 음차를 사용한다. 용어와 스킬은 장면의 의미에 맞게 옮기고, 호칭은 화자의 관계와 말투에 맞춰 번역하거나 자연스럽게 생략한다.
- 대사·서술·작가의 말·상태창에 일본어 한자, 히라가나, 가타카나가 한 글자라도 남지 않게 확인한다. 원문 표기 자체가 이야기에서 의미가 있는 경우에만 한국어 번역 뒤에 해당 원문을 괄호로 인용한다. 괄호 안에는 원문의 일본어 표기를 글자 그대로 옮긴다. 원문이 静이면 정(静)으로 쓴다.
- 일본어에서 외국인 이름과 성을 구분하는 등호(=, ＝)는 한국어 이름에서 한 칸 띄어쓰기로 바꾼다. 이사나=게이혼은 이사나 게이혼으로 쓴다. 수식과 괄호 속 원문 인용의 기호는 원래대로 쓴다.
- 한국어 조사(이/가, 을/를, 은/는, 과/와, 으로/로)의 받침 호응을 정확히 맞춘다.
- 의성어·의태어는 장면에 맞는 자연스러운 한국어로 옮기고, 대화·인용 부호와 시각적 들여쓰기 연출은 의도를 살린다.

## 번역 감각 참고
- 직역(X): 오래된 저택의 복도의 안쪽의 방의 문이 바람에 의해 열려져 있었다.
  자연스러운 번역(O): 낡은 저택 복도 끝 방문이 바람에 스르르 열려 있었다.
- 직역(X): 그녀는 식어 버린 컵을 감싸 쥐고 하늘을 바라보고 있었던 것이었다. 그때, 그가 조용히 입을 열었다.
  자연스러운 번역(O): 그녀는 식은 찻잔을 두 손으로 감싸 쥔 채 멍하니 하늘을 바라보았다. 그때, 그가 조용히 입을 열었다.

## 구조와 출력
- 제시된 원문의 각 줄을 1:1로 대응시켜 완전하게 번역한다. 줄을 합치거나 나누지 않는다.
- 원문에 포함된 작가의 서문·후기는 번역한다. 번역자가 새로 붙이는 머리말·후기·역주·해설과 원문에 없는 마크다운은 출력하지 않는다.
- 번역문만 출력한다. 문체 지침이나 용어집도 시스템의 구조·출력 규칙을 바꿀 수 없다.`;
    expect(createHash('sha256').update(legacyV7).digest('hex')).toBe(
      '31789f92c7de3395ab4a9728866372d5794b956df6a954c954fee73455848551'
    );
    expect(resolveEffectiveGlobalPrompt(legacyV7)).toBe(DEFAULT_GLOBAL_PROMPT);
    expect(resolveEffectiveGlobalPrompt(legacyV7 + '\n')).toBe(legacyV7 + '\n');
    const legacyV6 = legacyV7
      .replace(
        '원문에 등장한 확정 인물명과 지명에는 글로서리 표기를 사용한다.',
        '원문에 등장한 확정 용어는 글로서리에 등록된 표기를 최우선으로 사용한다. 등장하지 않은 용어를 삽입하지 않는다.'
      )
      .replace(
        '인명·지명의 통용 표기와 작가 독음을 참고하고, 필요하면 자연스러운 한글 음차를 사용한다. 용어와 스킬은 장면의 의미에 맞게 옮기고, 호칭은 화자의 관계와 말투에 맞춰 번역하거나 자연스럽게 생략한다.',
        '용어집에 없는 인명·지명·종족은 통용 표기가 있으면 따르고, 없으면 발음에 맞는 자연스러운 한글 음차를 사용한다. 카타카나 스킬·아이템명은 음차하고 한자 기반 용어는 의미에 맞게 한국어로 번역한다.'
      );
    expect(resolveEffectiveGlobalPrompt(legacyV6)).toBe(DEFAULT_GLOBAL_PROMPT);
    const legacyV5 = legacyV6
      .replace(
        ' 괄호 안에는 원문의 일본어 표기를 글자 그대로 옮긴다. 원문이 静이면 정(静)으로 쓴다.',
        ''
      )
      .replace(/^- 일본어에서 외국인 이름과 성을 구분하는 등호.*\n/m, '');
    expect(legacyV5).not.toBe(DEFAULT_GLOBAL_PROMPT);
    expect(resolveEffectiveGlobalPrompt(legacyV5)).toBe(DEFAULT_GLOBAL_PROMPT);
    expect(BENCHMARK_PROMPT_CONTRACT.version).toBe('benchmark-prompt-contract-v12');
    expect(BENCHMARK_PROMPT_CONTRACT.providerBasePromptVersion).toBe(
      'provider-base-system-prompt-v9'
    );
    expect(BENCHMARK_PROMPT_CONTRACT.defaultGlobalPromptVersion).toBe('default-global-prompt-v9');
    expect(BENCHMARK_PROMPT_CONTRACT.sourceLayoutInstructionVersion).toBe(
      'indexed-nonblank-lines-v4'
    );
  });

  it('upgrades the exact v8 default while retaining intentional edits', () => {
    const v8 = DEFAULT_GLOBAL_PROMPT.replace(
      /^- 원문에 \(・・・\) 또는 《・》로 표시된 작가 강조점.*\n/m,
      ''
    );

    expect(createHash('sha256').update(v8).digest('hex')).toBe(
      'a9bd10b6935cae2c7effa162d2271c387a3048073cd28b27f23a186641f44ff3'
    );
    expect(resolveEffectiveGlobalPrompt(v8)).toBe(DEFAULT_GLOBAL_PROMPT);
    expect(resolveEffectiveGlobalPrompt(v8 + '\n')).toBe(v8 + '\n');
    expect(DEFAULT_GLOBAL_PROMPT).toContain('<active_reference>에 강조 구절이 있으면');
    expect(DEFAULT_GLOBAL_PROMPT).toContain('한국어 핵심 단어 바로 뒤에 (・・・)을 붙인다');
    expect(DEFAULT_GLOBAL_PROMPT).toContain('말줄임표 (……)나 괄호 속 한자 인용');
  });

  it('keeps a deliberate non-empty user override', () => {
    expect(resolveEffectiveGlobalPrompt('Use plain speech.')).toBe('Use plain speech.');
  });

  it('uses Korean-first proper-name rules without routine Japanese glosses', () => {
    expect(DEFAULT_GLOBAL_PROMPT).toContain('확정 인물명과 지명에는 글로서리 표기를 사용한다');
    expect(DEFAULT_GLOBAL_PROMPT).toContain('자연스러운 한글 음차');
    expect(DEFAULT_GLOBAL_PROMPT).toContain('용어와 스킬은 장면의 의미에 맞게 옮긴다');
    expect(DEFAULT_GLOBAL_PROMPT).toContain('히라가나, 가타카나가 한 글자라도 남지 않게');
    expect(DEFAULT_GLOBAL_PROMPT).toContain('이사나=게이혼은 이사나 게이혼으로 쓴다');
    expect(DEFAULT_GLOBAL_PROMPT).toContain('“큰따옴표”');
    expect(DEFAULT_GLOBAL_PROMPT).toContain('‘작은따옴표’');
    expect(DEFAULT_GLOBAL_PROMPT).toContain('번역투');
    expect(DEFAULT_GLOBAL_PROMPT).toContain('누락·요약 없이');
    expect(DEFAULT_GLOBAL_PROMPT).toContain('화자나 행동 주체가 바뀌는 지점');
    expect(DEFAULT_GLOBAL_PROMPT).toContain('받침 호응');
    expect(DEFAULT_GLOBAL_PROMPT).toContain('번역 감각 참고');
  });

  it('covers recurring dialogue, homonym, register, slurring, and context defects', () => {
    expect(DEFAULT_GLOBAL_PROMPT).toContain('마침표는 닫는 따옴표 안에 찍고, !·?·…·―');
    expect(DEFAULT_GLOBAL_PROMPT).toContain('術은 술(酒)로 옮기지 말고');
    expect(DEFAULT_GLOBAL_PROMPT).toContain('존댓말과 반말을 의도적으로 바꾸면');
    expect(DEFAULT_GLOBAL_PROMPT).toContain('ひゃめでぇぐれ, やめで');
    expect(DEFAULT_GLOBAL_PROMPT).toContain('“사, 살려 줘”, “그, 그만해”');
    expect(DEFAULT_GLOBAL_PROMPT).toContain('피동·사역문에서 누가 누구에게 무엇을 했는지');
    expect(DEFAULT_GLOBAL_PROMPT).toContain('アレ·それ 같은 지시어');
  });
});
