import { describe, it, expect } from 'vitest';
import {
  buildStructuralRetryDiagnostics,
  buildSurgicalGlossaryRepair,
  buildSurgicalMissingLineRepair,
  countChunkRepairableIssues,
  selectGlossaryRepairEscalationModel,
  shouldAdoptGlossaryRepair,
} from '@/modules/translation/application/repair-translation';
import {
  buildFinalTranslationUserMessage,
  buildRepairUserMessage,
} from '@/modules/translation/domain/translation-prompt-contract';
import type { QualityWarning } from '@/modules/translation/application/quality-validation';

const warn = (code: string, severity: QualityWarning['severity'] = 'warning'): QualityWarning => ({
  code,
  message: code,
  severity,
});

describe('countChunkRepairableIssues', () => {
  it('returns zero for a clean chunk', () => {
    const source = '첫 문단이다.\n\n둘째 문단이다.';
    const translated = '첫 문단이다.\n\n둘째 문단이다.';
    expect(countChunkRepairableIssues(source, translated)).toBe(0);
  });

  it('counts empty output as one issue', () => {
    expect(countChunkRepairableIssues('原文\n\n本文', '   ')).toBe(1);
  });

  it('counts paragraph drift', () => {
    const source = '一\n\n二\n\n三';
    const translated = '일 이 삼';
    expect(countChunkRepairableIssues(source, translated)).toBeGreaterThanOrEqual(1);
  });

  it('does not count POSSIBLE_TRUNCATION — chunks end mid-sentence legitimately', () => {
    const source = '「これは中途半端な\n台詞だ';
    const translated = '「이건 중간에 끝나는\n대사야';
    expect(countChunkRepairableIssues(source, translated)).toBe(0);
  });
});

describe('shouldAdoptGlossaryRepair', () => {
  it('adopts when mismatches decrease and structure does not worsen', () => {
    expect(
      shouldAdoptGlossaryRepair({
        missedBefore: 3,
        missedAfter: 1,
        originalWarnings: [warn('SUSPICIOUSLY_SHORT')],
        repairedWarnings: [warn('SUSPICIOUSLY_SHORT')],
        retryHadApiTruncation: false,
      })
    ).toBe(true);
  });

  it('rejects a glossary improvement when line alignment is still invalid', () => {
    expect(
      shouldAdoptGlossaryRepair({
        missedBefore: 3,
        missedAfter: 1,
        originalWarnings: [warn('PARAGRAPH_COUNT_MISMATCH')],
        repairedWarnings: [warn('PARAGRAPH_COUNT_MISMATCH')],
        retryHadApiTruncation: false,
      })
    ).toBe(false);
  });

  it('adopts when the repair also fixes the structural issue', () => {
    expect(
      shouldAdoptGlossaryRepair({
        missedBefore: 2,
        missedAfter: 0,
        originalWarnings: [warn('PARAGRAPH_COUNT_MISMATCH')],
        repairedWarnings: [],
        retryHadApiTruncation: false,
      })
    ).toBe(true);
  });

  it('rejects when mismatches did not decrease', () => {
    expect(
      shouldAdoptGlossaryRepair({
        missedBefore: 2,
        missedAfter: 2,
        originalWarnings: [],
        repairedWarnings: [],
        retryHadApiTruncation: false,
      })
    ).toBe(false);
  });

  it('rejects when the repair truncated the output', () => {
    expect(
      shouldAdoptGlossaryRepair({
        missedBefore: 2,
        missedAfter: 0,
        originalWarnings: [],
        repairedWarnings: [],
        retryHadApiTruncation: true,
      })
    ).toBe(false);
  });

  it('rejects when the repair introduced a new structural failure', () => {
    expect(
      shouldAdoptGlossaryRepair({
        missedBefore: 2,
        missedAfter: 0,
        originalWarnings: [],
        repairedWarnings: [warn('PARAGRAPH_COUNT_MISMATCH')],
        retryHadApiTruncation: false,
      })
    ).toBe(false);
  });
});

describe('buildRepairUserMessage', () => {
  it('returns null without repair instructions', () => {
    expect(
      buildRepairUserMessage({
        sourceText: '초안',
        sourceLanguage: 'ja',
        targetLanguage: 'ko',
      })
    ).toBeNull();
  });

  it('wraps instructions and draft in the revision contract', () => {
    const message = buildRepairUserMessage({
      sourceText: '초안 본문',
      sourceLanguage: 'ja',
      targetLanguage: 'ko',
      repairInstructions: '용어를 바꿔라.',
    });
    expect(message).toContain('용어를 바꿔라.');
    expect(message).toContain('초안 본문');
    expect(message).toContain('ONLY the complete revised text');
  });
});

describe('buildFinalTranslationUserMessage', () => {
  it('uses the repair contract when repair instructions are present', () => {
    const message = buildFinalTranslationUserMessage({
      sourceText: '초안',
      sourceLanguage: 'ja',
      targetLanguage: 'ko',
      repairInstructions: '용어를 바꿔라.',
    });
    expect(message).toContain('revision');
    expect(message).not.toContain('Translate the following Japanese text');
  });

  it('keeps the normal indexed translate template otherwise', () => {
    const message = buildFinalTranslationUserMessage({
      sourceText: '原文',
      sourceLanguage: 'ja',
      targetLanguage: 'ko',
    });
    expect(message).toContain('LINE-ID CONTRACT:');
    expect(message).toContain('[1] 原文');
  });

  it('supports surgical [[line]] glossary patching with zero unrelated-line changes', () => {
    const source = '蒼の鍵を探す。\n\n関係ない行。\n王立魔導学院へ向かう。';
    const draft = '푸른빛 열쇠를 찾는다.\n\n관계없는 줄.\n왕립 마법학교로 향한다.';
    const plan = buildSurgicalGlossaryRepair(source, draft, [
      { termJa: '蒼の鍵', termKo: '푸른 열쇠' },
      { termJa: '王立魔導学院', termKo: '왕립 마도학원' },
    ]);

    expect(plan).not.toBeNull();
    expect(plan!.affectedLines).toEqual([1, 4]);
    expect(plan!.request.sourceText).toBe(
      '[[1]] 푸른빛 열쇠를 찾는다.\n[[4]] 왕립 마법학교로 향한다.'
    );
    expect(plan!.request.repairInstructions).toContain('받침 호응');

    const patched = plan!.apply(
      '[[1]] 푸른 열쇠를 찾는다.\n[[4]] 왕립 마도학원으로 향한다.',
      'stop'
    );
    expect(patched).toBe('푸른 열쇠를 찾는다.\n\n관계없는 줄.\n왕립 마도학원으로 향한다.');

    expect(plan!.apply('[[1]] 푸른 열쇠를 찾는다.', 'stop')).toBeNull();
    expect(
      plan!.apply('[[1]] 푸른 열쇠를 찾는다.\n[[4]] 왕립 마도학원으로 향한다.', 'length')
    ).toBeNull();
    expect(
      plan!.apply('[[1]] 푸른 열쇠를 찾는다.\n[[4]] 왕립 마도학원으로 향한다.', 'content_filter')
    ).toBeNull();
    expect(
      plan!.apply('[[1]] 푸른빛 열쇠를 찾는다.\n[[4]] 왕립 마법학교로 향한다.', 'stop')
    ).toBeNull();
    expect(plan!.apply('[[1]] 푸른 열쇠\n[[4]] 왕립 마도학원', 'stop')).not.toBeNull();

    const indentedPlan = buildSurgicalGlossaryRepair('　　蒼の鍵', '　　푸른빛 열쇠', [
      { termJa: '蒼の鍵', termKo: '푸른 열쇠' },
    ]);
    expect(indentedPlan!.apply('[[1]]  푸른 열쇠', 'stop')).toBe('　　푸른 열쇠');
  });

  it('returns null for surgical glossary patching when line layout does not align', () => {
    const plan = buildSurgicalGlossaryRepair('蒼の鍵。\n\n二行目。', '푸른빛 열쇠. 둘째 줄.', [
      { termJa: '蒼の鍵', termKo: '푸른 열쇠' },
    ]);
    expect(plan).toBeNull();
  });

  it('keeps aligned rows whose replacement changes a quantity or adds Japanese script', () => {
    const source = 'リナは10枚渡した。\nメイも来た。\nマキは帰る。\n遠くにいた。';
    const draft = '리이너가 10장을 줬다.\n미이도 왔다.\n마아키가 돌아간다.\n멀리 있었다.';
    const terms = [
      { termJa: 'リナ', termKo: '리나' },
      { termJa: 'メイ', termKo: '메이' },
      { termJa: 'マキ', termKo: '마키' },
    ];
    const plan = buildSurgicalGlossaryRepair(source, draft, terms)!;
    expect(
      plan.apply('[[1]] 리나가 11장을 줬다.\n[[2]] 메이도 来왔다.\n[[3]] 마키가 돌아간다.', 'stop')
    ).toBe('리이너가 10장을 줬다.\n미이도 왔다.\n마키가 돌아간다.\n멀리 있었다.');
  });
  it('rejects insertion on the wrong line and keeps other source-backed spellings', () => {
    const source = '門番は蒼の鍵を探す。\n王立魔導学院へ向かう。';
    const draft = '문지기는 푸른빛 열쇠를 찾는다.\n왕립 마법학교로 향한다.';
    const targets = [
      { termJa: '蒼の鍵', termKo: '푸른 열쇠' },
      { termJa: '王立魔導学院', termKo: '왕립 마도학원' },
    ];
    const plan = buildSurgicalGlossaryRepair(source, draft, targets, [
      ...targets,
      { termJa: '門番', termKo: '문지기' },
    ])!;
    expect(
      plan.apply('[[1]] 문지기는 왕립 마도학원을 찾는다.\n[[2]] 푸른 열쇠를 찾아 나선다.', 'stop')
    ).toBeNull();
    expect(
      plan.apply('[[1]] 경비원은 푸른 열쇠를 찾는다.\n[[2]] 왕립 마도학원으로 향한다.', 'stop')
    ).toBeNull();
    expect(
      plan.apply('[[1]] 문지기는 푸른 열쇠를 찾는다.\n[[2]] 왕립 마도학원으로 향한다.', 'stop')
    ).toBe('문지기는 푸른 열쇠를 찾는다.\n왕립 마도학원으로 향한다.');
  });

  it('builds surgical missing-line repair for 1-5 omitted indexed IDs and skips >5', () => {
    const source = '一\n\n二\n三\n四';
    const partial = '하나\n\n둘\n\n넷';
    const plan = buildSurgicalMissingLineRepair(source, partial, [3]);

    expect(plan).not.toBeNull();
    expect(plan!.missingIds).toEqual([3]);
    expect(plan!.request.sourceText).toBe('[3] 三');
    expect(plan!.request.temperatureOverride).toBe(0.3);
    expect(plan!.apply('[3] 셋', 'stop')).toBe('하나\n\n둘\n셋\n넷');
    expect(plan!.apply('[3] 셋', 'content_filter')).toBeNull();
    expect(buildSurgicalMissingLineRepair(source, partial, [1, 2, 3, 4, 5, 6])).toBeNull();
  });

  it('includes retry diagnostics when supplied for structural/omission retries', () => {
    const diag = buildStructuralRetryDiagnostics('一\n\n二\n三', '일\n이\n\n삼\n사', [
      warn('PARAGRAPH_COUNT_MISMATCH'),
    ]);
    expect(diag).toContain('expected exactly 4');
    expect(diag).toContain('Blank-line drift');

    const message = buildFinalTranslationUserMessage({
      sourceText: '一\n\n二\n三',
      sourceLanguage: 'ja',
      targetLanguage: 'ko',
      retryDiagnostics: diag,
    });
    expect(message).toContain('<retry_diagnostics>');
    expect(message).toContain('expected exactly 4');
  });
});

describe('selectGlossaryRepairEscalationModel', () => {
  const cpaContext = { providerPreference: 'auto' as const, cpaApiKey: 'cpa-key' };

  it('escalates deepseek flash to muse when CPA is available and lite to flash', () => {
    expect(selectGlossaryRepairEscalationModel('deepseek/deepseek-v4-flash', cpaContext)).toBe(
      'muse-spark-1.3-contributor'
    );
    expect(
      selectGlossaryRepairEscalationModel('deepseek/deepseek-v4-lite', {
        providerPreference: 'auto',
        openRouterApiKey: 'or-key',
        cpaApiKey: 'cpa-key',
      })
    ).toBe('deepseek/deepseek-v4-flash');
  });

  it('falls back to deepseek pro when CPA is not configured', () => {
    expect(
      selectGlossaryRepairEscalationModel('deepseek/deepseek-v4-flash', {
        providerPreference: 'auto',
        openRouterApiKey: 'or-key',
      })
    ).toBe('deepseek/deepseek-v4-pro');
  });

  it('escalates within the DeepSeek family for native and openrouter preferences', () => {
    for (const preference of ['deepseek-native', 'openrouter'] as const) {
      const context = {
        providerPreference: preference,
        deepSeekApiKey: 'ds-key',
        openRouterApiKey: 'or-key',
        cpaApiKey: 'cpa-key',
      };
      expect(selectGlossaryRepairEscalationModel('deepseek/deepseek-v4-flash', context)).toBe(
        'deepseek/deepseek-v4-pro'
      );
      expect(selectGlossaryRepairEscalationModel('deepseek/deepseek-v4-lite', context)).toBe(
        'deepseek/deepseek-v4-flash'
      );
    }
  });

  it('never escalates to a model unreachable from the active provider', () => {
    expect(
      selectGlossaryRepairEscalationModel('deepseek/deepseek-v4-flash', {
        providerPreference: 'deepseek-native',
        openRouterApiKey: 'or-key',
      })
    ).toBeNull();
    expect(
      selectGlossaryRepairEscalationModel('deepseek/deepseek-v4-flash', {
        providerPreference: 'auto',
        openRouterApiKey: 'or-key',
        cpaApiKey: 'cpa-key',
      })
    ).toBe('muse-spark-1.3-contributor');
  });

  it('returns null when there is no defined counterpart', () => {
    expect(selectGlossaryRepairEscalationModel('deepseek/deepseek-v4-pro', cpaContext)).toBeNull();
    expect(selectGlossaryRepairEscalationModel('anthropic/claude-haiku', cpaContext)).toBeNull();
  });

  it('lets a resolvable explicit override win and skips an unreachable one', () => {
    expect(
      selectGlossaryRepairEscalationModel(
        'deepseek/deepseek-v4-flash',
        { providerPreference: 'auto', openRouterApiKey: 'or-key', cpaApiKey: 'cpa-key' },
        'deepseek/deepseek-v4-pro'
      )
    ).toBe('deepseek/deepseek-v4-pro');
    expect(
      selectGlossaryRepairEscalationModel(
        'deepseek/deepseek-v4-flash',
        { providerPreference: 'deepseek-native', deepSeekApiKey: 'ds-key' },
        '  anthropic/claude-sonnet  '
      )
    ).toBeNull();
  });
});

it('uses the implicit spelling and sends only the drifted aligned lines to glossary repair', () => {
  const term = { termJa: 'カーク＝ライト', termKo: '커크=라이트', category: 'character' };
  const source = Array(3).fill('カークが走った。').join('\n');
  const draft = '커크가 달렸다.\n카크가 달렸다.\n카크도 달렸다.';
  const plan = buildSurgicalGlossaryRepair(source, draft, [term]);
  expect(plan?.affectedLines).toEqual([2, 3]);
  expect(plan?.request.repairInstructions).toContain('["カーク","커크"]');
  expect(plan?.apply('[[2]] 커크가 달렸다.\n[[3]] 커크도 달렸다.', 'stop')).toBe(
    '커크가 달렸다.\n커크가 달렸다.\n커크도 달렸다.'
  );
  expect(
    buildSurgicalGlossaryRepair(
      source,
      draft,
      [term],
      [term, { ...term, termJa: 'カーク・クレイ', termKo: '카크 클레이' }]
    )
  ).toBeNull();
});
