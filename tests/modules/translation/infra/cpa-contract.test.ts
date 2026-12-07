import { describe, expect, it } from 'vitest';
import {
  assertCpaReturnedModel,
  buildCpaRequestContract,
  cpaModelAcceptsMaxTokens,
  CpaModelContractError,
  parseCpaJsonCompletion,
  parseCpaResponsesCompletion,
  parseCpaSseCompletion,
} from '@/modules/translation/infra/cpa-contract';

const base = {
  workload: 'translate' as const,
  messages: [{ role: 'user', content: 'test' }],
  temperature: 0.3,
  maxTokens: 4096,
};

describe('CPA model invocation contracts', () => {
  it('disables DeepSeek thinking and forwards requested temperature for an off workload', () => {
    const contract = buildCpaRequestContract({
      ...base,
      modelName: 'deepseek-v4-flash',
      reasoning: 'off',
    });
    expect(contract).toEqual({
      stream: false,
      endpoint: 'chat/completions',
      body: {
        model: 'deepseek-v4-flash',
        messages: base.messages,
        max_tokens: 4096,
        thinking: { type: 'disabled' },
        temperature: 0.3,
      },
    });
  });

  it('maps CPA DeepSeek reasoning to its native effective efforts', () => {
    const contract = buildCpaRequestContract({
      ...base,
      modelName: 'deepseek-v4-pro',
      reasoning: 'xhigh',
    });
    expect(contract.body).toMatchObject({
      thinking: { type: 'enabled' },
      reasoning_effort: 'max',
    });
    expect(contract.body).not.toHaveProperty('temperature');
  });

  it('uses Kimi streaming and omits fixed sampling fields', () => {
    const contract = buildCpaRequestContract({
      ...base,
      modelName: 'kimi-k3',
      reasoning: 'xhigh',
    });
    expect(contract.stream).toBe(true);
    expect(contract.body).toMatchObject({
      model: 'kimi-k3',
      reasoning_effort: 'max',
      max_tokens: 4096,
      stream: true,
    });
    expect(contract.body).not.toHaveProperty('temperature');
    expect(contract.body).not.toHaveProperty('top_p');
  });

  it('fails closed when a mandatory-reasoning model receives off', () => {
    expect(() =>
      buildCpaRequestContract({
        ...base,
        modelName: 'kimi-k3',
        reasoning: 'off',
      })
    ).toThrow(CpaModelContractError);
  });

  it('uses the verified Qwen preview shape and omits max_tokens', () => {
    const contract = buildCpaRequestContract({
      ...base,
      modelName: 'qwen3.8-max-preview',
      reasoning: 'low',
    });
    expect(contract.body).toMatchObject({
      enable_thinking: true,
      reasoning_effort: 'low',
      stream: true,
    });
    expect(contract.body).not.toHaveProperty('max_tokens');
  });

  it.each(['gpt-5.6-luna', 'gpt-5.6-terra', 'gpt-5.6-sol'])(
    'uses the verified CPA GPT-5.6 non-off contract for %s',
    (modelName) => {
      const contract = buildCpaRequestContract({
        ...base,
        modelName,
        reasoning: 'xhigh',
        responseFormat: { type: 'json_object' },
      });
      expect(contract).toEqual({
        stream: false,
        endpoint: 'chat/completions',
        body: {
          model: modelName,
          messages: base.messages,
          reasoning_effort: 'xhigh',
          response_format: { type: 'json_object' },
        },
      });
      expect(cpaModelAcceptsMaxTokens(modelName)).toBe(false);
    }
  );

  it.each(['gpt-5.6-luna', 'gpt-5.6-terra', 'gpt-5.6-sol'])(
    'fails closed when %s is assigned a reasoning-off workload',
    (modelName) => {
      expect(() =>
        buildCpaRequestContract({
          ...base,
          modelName,
          reasoning: 'off',
        })
      ).toThrow(CpaModelContractError);
    }
  );

  it('uses the verified route-minimal contract for CPA Muse', () => {
    const contract = buildCpaRequestContract({
      ...base,
      modelName: 'muse-spark-1.3-contributor',
      reasoning: 'off',
    });
    expect(contract).toEqual({
      endpoint: 'responses',
      stream: false,
      body: {
        model: 'muse-spark-1.3-contributor',
        input: base.messages,
      },
    });
  });
});

describe('CPA response receipts', () => {
  it('parses a completed Muse Responses receipt and normalizes usage', () => {
    const completion = parseCpaResponsesCompletion(
      JSON.stringify({
        model: 'muse-spark-1.3-contributor',
        status: 'completed',
        output: [
          { type: 'reasoning', content: [] },
          { type: 'message', content: [{ type: 'output_text', text: '번역' }] },
        ],
        usage: {
          input_tokens: 10,
          input_tokens_details: { cached_tokens: 4 },
          output_tokens: 6,
          output_tokens_details: { reasoning_tokens: 2 },
        },
      })
    );

    expect(completion).toMatchObject({
      returnedModelName: 'muse-spark-1.3-contributor',
      content: '번역',
      finishReason: 'stop',
      usage: {
        prompt_tokens: 10,
        completion_tokens: 6,
        cache_read_input_tokens: 4,
        completion_tokens_details: { reasoning_tokens: 2 },
      },
    });
  });

  it('parses only final GPT JSON content and preserves reasoning usage', () => {
    const completion = parseCpaJsonCompletion(
      JSON.stringify({
        model: 'gpt-5.6-sol',
        choices: [
          {
            message: {
              reasoning_content: 'hidden',
              content: '{"ok":true}',
            },
            finish_reason: 'stop',
          },
        ],
        usage: {
          completion_tokens: 12,
          completion_tokens_details: { reasoning_tokens: 8 },
        },
      })
    );
    expect(completion).toMatchObject({
      returnedModelName: 'gpt-5.6-sol',
      content: '{"ok":true}',
      finishReason: 'stop',
      usage: {
        completion_tokens_details: { reasoning_tokens: 8 },
      },
    });
    expect(completion.content).not.toContain('hidden');
  });

  it('parses only final SSE content and requires terminal evidence', () => {
    const completion = parseCpaSseCompletion(
      [
        'data: {"model":"k3","choices":[{"delta":{"reasoning_content":"hidden","content":"안"},"finish_reason":null}]}',
        'data: {"model":"k3","choices":[{"delta":{"content":"녕"},"finish_reason":"stop"}],"usage":{"prompt_tokens":2,"completion_tokens":1}}',
        'data: [DONE]',
        '',
      ].join('\n')
    );
    expect(completion).toMatchObject({
      returnedModelName: 'k3',
      content: '안녕',
      finishReason: 'stop',
    });
    expect(completion.content).not.toContain('hidden');
  });

  it('rejects incomplete JSON receipts', () => {
    expect(() =>
      parseCpaJsonCompletion('{"choices":[{"message":{"content":"ok"},"finish_reason":"stop"}]}')
    ).toThrow(CpaModelContractError);
  });

  it('accepts only recorded route aliases', () => {
    expect(() =>
      assertCpaReturnedModel('muse-spark-1.3-contributor', 'muse-spark-1.3-contributor')
    ).not.toThrow();
    expect(() => assertCpaReturnedModel('kimi-k3', 'k3')).not.toThrow();
    expect(() => assertCpaReturnedModel('grok-4.5', 'grok-4.5-build')).not.toThrow();
    expect(() => assertCpaReturnedModel('gpt-5.6-sol', 'other-model')).toThrow(
      CpaModelContractError
    );
  });
});
