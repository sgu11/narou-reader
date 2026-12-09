import { describe, expect, it } from 'vitest';
import {
  buildChunkContinuityInstruction,
  buildEpisodeTranslationMessages,
  buildFinalTranslationUserMessage,
  buildSourceLayoutInstruction,
  finalizeProviderTranslationOutput,
  resolveTranslationTemperature,
} from '@/modules/translation/domain/translation-prompt-contract';
import {
  BASE_REPAIR_SYSTEM_PROMPT,
  BASE_SYSTEM_PROMPT,
  buildTranslationSystemPrompt,
} from '@/modules/translation/domain/translation-system-prompt';

describe('translation prompt contract', () => {
  it('restores dialogue quotes around an unchanged punctuation-only reaction', () => {
    const result = finalizeProviderTranslationOutput('[1] ―――\n[2] "……!"\n[3] 왜?', {
      sourceText: '「―――」\n\n「……！」\n「どうして？」',
      sourceLanguage: 'ja',
      targetLanguage: 'ko',
    });
    expect(result.translatedText).toBe('“―――”\n\n“……!”\n왜?');
  });

  it('states exact single-newline and blank-line layout requirements for unnumbered mode', () => {
    const instruction = buildSourceLayoutInstruction('一行目\n\n三行目\n');

    expect(instruction).toContain('exactly 4 newline-separated line segment(s)');
    expect(instruction).toContain('2, 4');
    expect(instruction).toContain('Do not merge, split, remove, or add');
  });

  it('pairs Japanese and Korean boundary tails as context only', () => {
    const instruction = buildChunkContinuityInstruction({
      sourceText: '新しい本文',
      sourceLanguage: 'ja',
      targetLanguage: 'ko',
      previousChunkSourceTail: '前の日本語',
      previousChunkTranslation: '앞선 한국어',
      chunkLabel: '2/3',
    });

    expect(instruction).toContain('Previous Japanese source tail:\n前の日本語');
    expect(instruction).toContain('Previous Korean translation tail:\n앞선 한국어');
    expect(instruction).toContain('CONTEXT ONLY');
  });

  it('encodes non-blank lines as [1]..[N] and injects chunk-local active reference without fake ack turns', () => {
    const messages = buildEpisodeTranslationMessages(
      buildTranslationSystemPrompt('style', ''),
      {
        sourceText: '一行目。\n\n三行目。',
        sourceLanguage: 'ja',
        targetLanguage: 'ko',
        activeReference: '- ハルカ → 하루카',
        previousChunkSourceTail: '前の行',
        previousChunkTranslation: '이전 줄',
        chunkLabel: '2/2',
      },
      'Rolling summary'
    );

    expect(messages).toHaveLength(2);
    expect(messages[0]?.role).toBe('system');
    expect(messages[1]?.role).toBe('user');
    expect(messages[1]?.content).toContain('<context_pack>');
    expect(messages[1]?.content).toContain('<chunk_continuity>');
    expect(messages[1]?.content).toContain(
      '<active_reference>\n- ハルカ → 하루카\n</active_reference>'
    );
    expect(messages[1]?.content).toContain('LINE-ID CONTRACT:');
    expect(messages[1]?.content).toContain('[1] 一行目。\n[2] 三行目。');
    expect(messages[1]?.content).not.toContain('Blank line positions');
  });

  it('requires emphasis punctuation in translation mode even with custom guidelines', () => {
    const activeReference =
      'Author-supplied emphasis dots (mark the corresponding Korean key word with (・・・) right after the word):\n- 運よく';
    const [system, user] = buildEpisodeTranslationMessages(
      buildTranslationSystemPrompt('Use formal Korean.', ''),
      {
        sourceText: '運よく資料を見つけた。',
        sourceLanguage: 'ja',
        targetLanguage: 'ko',
        activeReference,
      }
    );

    expect(system.content).toContain(
      'author emphasis marked with (・・・) or 《・》 in the source or listed in <active_reference>'
    );
    expect(system.content).toContain(
      'put (・・・) immediately after the corresponding Korean key word'
    );
    expect(system.content).toContain(
      'Do not convert the dots to (……), omit them, or treat them as a parenthesized Hanja citation'
    );
    expect(system.content).toContain('Use formal Korean.');
    expect(user.content).toContain(
      `<active_reference>\n${activeReference}\n</active_reference>\n\n`
    );
    expect(user.content).toContain('<source_text>\n[1] 運よく資料を見つけた。\n</source_text>');
    expect(BASE_REPAIR_SYSTEM_PROMPT).not.toContain('author emphasis');
  });

  it('splits translation-only and repair-mode system prompts cleanly', () => {
    expect(buildTranslationSystemPrompt('style', 'glossary', { mode: 'translate' })).toContain(
      BASE_SYSTEM_PROMPT
    );
    expect(buildTranslationSystemPrompt('style', 'glossary', { mode: 'repair' })).toBe(
      BASE_REPAIR_SYSTEM_PROMPT
    );
  });

  it('decodes indexed output with blank-line restoration and Japanese punctuation cleanup', () => {
    const finalized = finalizeProviderTranslationOutput('[1] 첫 줄이다。\n[2] 둘째 줄、끝。', {
      sourceText: '一行目。\n\n三行目。',
      sourceLanguage: 'ja',
      targetLanguage: 'ko',
    });

    expect(finalized.translatedText).toBe('첫 줄이다.\n\n둘째 줄, 끝.');
    expect(finalized.missingIndexedLineIds).toBeUndefined();
  });

  it('applies the quotation style in provider output and asks correction modes to follow it', () => {
    const sourceText = 'まず「予知」を覚えた。\n\n『魔法図鑑』という本を読んだ。';
    const output = '[1] 우선 「예지」를 배웠다.\n[2] 『마법 도감』이라는 책을 읽었다.';
    expect(
      finalizeProviderTranslationOutput(output, {
        sourceText,
        sourceLanguage: 'ja',
        targetLanguage: 'ko',
      }).translatedText
    ).toBe('우선 ‘예지’를 배웠다.\n\n《마법 도감》이라는 책을 읽었다.');
    for (const mode of ['translate', 'repair', 'contextual-review'] as const) {
      const prompt = buildTranslationSystemPrompt('', '', { mode });
      expect(prompt).toContain('inline skill labels such as ‘예지’');
      expect(prompt).toContain('book titles such as 《마법 도감》');
    }
  });

  it.each([true, false])(
    'cleans title brackets in an author note with indexedLines=%s',
    (indexedLines) => {
      const draft = '　『마녀와 용병』(「魔女と傭兵」)이다。　';
      const request = {
        sourceText: '　『魔女と傭兵』です。',
        sourceLanguage: 'ja',
        targetLanguage: 'ko',
        indexedLines,
      } as const;
      const output = indexedLines ? `[1] ${draft}` : draft;

      expect(
        finalizeProviderTranslationOutput(output, { ...request, isAuthorNote: true }).translatedText
      ).toBe('　‘마녀와 용병’(「魔女と傭兵」)이다.');
      expect(finalizeProviderTranslationOutput(output, request).translatedText).toBe(
        '　『마녀와 용병』(「魔女と傭兵」)이다.'
      );
    }
  );

  it('cleans only the author sections of a folded request with aligned section markers', () => {
    const sourceText =
      '<<<PREFACE>>>\n「前書き」\n<<<END PREFACE>>>\n\n<<<MAIN>>>\n「本文」\n<<<END MAIN>>>\n\n<<<AFTERWORD>>>\n『後書き』\n<<<END AFTERWORD>>>';
    const raw = [
      '<<<PREFACE>>>',
      '「서문」',
      '<<<END PREFACE>>>',
      '<<<MAIN>>>',
      '「본문」',
      '<<<END MAIN>>>',
      '<<<AFTERWORD>>>',
      '『후기』',
      '<<<END AFTERWORD>>>',
    ]
      .map((line, index) => `[${index + 1}] ${line}`)
      .join('\n');
    const result = finalizeProviderTranslationOutput(raw, {
      sourceText,
      sourceLanguage: 'ja',
      targetLanguage: 'ko',
      sectionMarkers: true,
    });

    expect(result.translatedText).toBe(
      '<<<PREFACE>>>\n‘서문’\n<<<END PREFACE>>>\n\n<<<MAIN>>>\n「본문」\n<<<END MAIN>>>\n\n<<<AFTERWORD>>>\n‘후기’\n<<<END AFTERWORD>>>'
    );
  });

  it('does not infer note boundaries from changed markers', () => {
    const sourceText = '<<<MAIN>>>\n「本文」\n<<<END MAIN>>>';
    const output = '[1] <<<PREFACE>>>\n[2] 「본문」\n[3] <<<END PREFACE>>>';
    const result = finalizeProviderTranslationOutput(output, {
      sourceText,
      sourceLanguage: 'ja',
      targetLanguage: 'ko',
      sectionMarkers: true,
    });

    expect(result.translatedText).toContain('「본문」');
  });

  it('resolves DeepSeek off-reasoning translate temperature to 0.65 while keeping repair and Muse at 0.3', () => {
    expect(resolveTranslationTemperature('deepseek/deepseek-v4-flash', 'off', {})).toBe(0.65);
    expect(resolveTranslationTemperature('opencode-go/deepseek-v4.1-flash', 'off', {})).toBe(0.65);
    expect(
      resolveTranslationTemperature('deepseek/deepseek-v4-flash', 'off', {
        repairInstructions: 'fix term',
      })
    ).toBe(0.3);
    expect(resolveTranslationTemperature('deepseek/deepseek-v4-flash', 'high', {})).toBe(0.3);
    expect(resolveTranslationTemperature('opencode-go/muse-spark-1.3-contributor', 'off', {})).toBe(
      0.3
    );
    expect(
      resolveTranslationTemperature('opencode-go/muse-spark-1.3-contributor', 'off', {
        temperatureOverride: 0.5,
      })
    ).toBe(0.5);
  });

  it('supports explicit unnumbered translation mode when indexedLines is false', () => {
    const message = buildFinalTranslationUserMessage({
      sourceText: '一行目\n\n三行目',
      sourceLanguage: 'ja',
      targetLanguage: 'ko',
      indexedLines: false,
    });
    expect(message).toContain('LAYOUT CONTRACT:');
    expect(message).toContain('Translate the following Japanese text to Korean');
  });
});
