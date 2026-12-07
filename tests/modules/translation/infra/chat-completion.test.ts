import { describe, expect, it } from 'vitest';
import {
  buildChatCompletionBody,
  resolveChatCompletionEndpoint,
} from '@/modules/translation/infra/chat-completion';

const messages = [
  { role: 'system', content: 'Return JSON.' },
  { role: 'user', content: 'hello' },
];

describe('resolveChatCompletionEndpoint', () => {
  it('uses native DeepSeek for deepseek models when a native key is configured', () => {
    expect(
      resolveChatCompletionEndpoint({
        modelName: 'deepseek/deepseek-v4-flash',
        deepSeekApiKey: 'sk-ds',
        openRouterApiKey: 'sk-or',
        deepSeekApiUrl: 'https://api.deepseek.com',
      })
    ).toEqual({
      provider: 'deepseek-native',
      url: 'https://api.deepseek.com/chat/completions',
      apiKey: 'sk-ds',
    });
  });

  it('falls back to OpenRouter when native DeepSeek is unavailable', () => {
    expect(
      resolveChatCompletionEndpoint({
        modelName: 'deepseek/deepseek-v4-flash',
        openRouterApiKey: 'sk-or',
        deepSeekApiUrl: 'https://api.deepseek.com',
      }).provider
    ).toBe('openrouter');
  });

  it('uses the CPA Responses endpoint for Muse', () => {
    expect(
      resolveChatCompletionEndpoint({
        modelName: 'muse-spark-1.3-contributor',
        cpaApiKey: 'sk-cpa',
        cpaApiUrl: 'https://cpa.example/v1',
        deepSeekApiUrl: 'https://api.deepseek.com',
      })
    ).toEqual({
      provider: 'cpa',
      url: 'https://cpa.example/v1/responses',
      apiKey: 'sk-cpa',
    });
  });
});

describe('buildChatCompletionBody', () => {
  it('uses native DeepSeek model ids and user_id on direct DeepSeek calls', () => {
    expect(
      buildChatCompletionBody({
        provider: 'deepseek-native',
        workload: 'extraction',
        modelName: 'deepseek/deepseek-v4-flash',
        messages,
        temperature: 0.1,
        maxTokens: 4096,
        responseFormat: { type: 'json_object' },
        userId: 'user@example.com',
      })
    ).toMatchObject({
      model: 'deepseek-flash',
      messages,
      temperature: 0.1,
      max_tokens: 4096,
      response_format: { type: 'json_object' },
      user_id: 'user-example-com',
    });
  });

  it('honors an explicit reasoning override on native DeepSeek', () => {
    const body = buildChatCompletionBody({
      provider: 'deepseek-native',
      workload: 'translate',
      modelName: 'deepseek/deepseek-v4-flash',
      messages,
      temperature: 0,
      maxTokens: 2000,
      reasoning: 'xhigh',
    });
    expect(body).toMatchObject({
      thinking: { type: 'enabled' },
      reasoning_effort: 'max',
    });
  });

  it('keeps OpenRouter model ids and session_id on OpenRouter calls', () => {
    expect(
      buildChatCompletionBody({
        provider: 'openrouter',
        workload: 'summary',
        modelName: 'deepseek/deepseek-v4-flash',
        messages,
        temperature: 0.2,
        maxTokens: 2048,
        sessionId: 'translation-session:abc',
      })
    ).toMatchObject({
      model: 'deepseek/deepseek-v4-flash',
      messages,
      temperature: 0.2,
      max_tokens: 2048,
      session_id: 'translation-session:abc',
      reasoning: { effort: 'none', exclude: true },
    });
  });
});
