import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  buildOpenRouterRoutingBody: vi.fn(),
  buildOpenRouterRoutingBodyForPolicy: vi.fn(),
  resolveWorkloadProfile: vi.fn(),
}));

vi.mock('@/lib/env', () => ({
  env: { OPENROUTER_DEFAULT_MODEL: 'google/gemini-2.5-flash' },
  buildOpenRouterRoutingBody: mocks.buildOpenRouterRoutingBody,
  buildOpenRouterRoutingBodyForPolicy: mocks.buildOpenRouterRoutingBodyForPolicy,
  resolveWorkloadProfile: mocks.resolveWorkloadProfile,
}));

vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock('@/lib/ops-metrics', () => ({
  extractUsageTelemetry: () => ({
    cacheHitTokens: null,
    cacheWriteTokens: null,
    cacheMissTokens: null,
    reasoningTokens: null,
  }),
  recordOpenRouterError: vi.fn(),
}));

import { OpenRouterProvider } from '@/modules/translation/infra/openrouter-provider';

function successfulResponse() {
  return new Response(
    JSON.stringify({
      model: 'google/gemini-2.5-flash',
      choices: [{ message: { content: '번역문' }, finish_reason: 'stop' }],
      usage: {},
    }),
    { status: 200 }
  );
}

describe('OpenRouterProvider episode output budget', () => {
  beforeEach(() => {
    mocks.buildOpenRouterRoutingBody.mockReset();
    mocks.buildOpenRouterRoutingBodyForPolicy.mockReset();
    mocks.resolveWorkloadProfile.mockReset();
    mocks.buildOpenRouterRoutingBody.mockReturnValue({});
    mocks.buildOpenRouterRoutingBodyForPolicy.mockReturnValue({});
    mocks.resolveWorkloadProfile.mockReturnValue({
      modelName: 'google/gemini-2.5-flash',
      reasoning: 'off',
      maxTokens: 8192,
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(successfulResponse()));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('uses the configured translate profile for the initial OpenRouter request', async () => {
    const provider = new OpenRouterProvider('test-key', 'google/gemini-2.5-flash');

    const result = await provider.translate({
      sourceText: '短い本文',
      sourceLanguage: 'ja',
      targetLanguage: 'ko',
    });

    const body = JSON.parse((vi.mocked(fetch).mock.calls[0][1] as RequestInit).body as string);
    expect(body.max_tokens).toBe(8192);
    expect(result.returnedModelName).toBe('google/gemini-2.5-flash');
    expect(mocks.resolveWorkloadProfile).toHaveBeenCalledWith('translate');
  });

  it('returns the first truncated response from a bounded correction without another completion', async () => {
    const provider = new OpenRouterProvider('test-key', 'google/gemini-2.5-flash');
    vi.mocked(fetch).mockResolvedValueOnce(
      Response.json({
        choices: [{ message: { content: '[[body:1]] 미완성' }, finish_reason: 'length' }],
      })
    );
    const result = await provider.translate({
      sourceText: '[[body:1]] 馬',
      repairInstructions: 'Replace the fragment',
      sourceLanguage: 'ja',
      targetLanguage: 'ko',
      singleAttempt: true,
    });
    expect(result.finishReason).toBe('length');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('uses a frozen profile without re-resolving environment policy', async () => {
    const provider = new OpenRouterProvider(
      'test-key',
      'google/gemini-2.5-flash',
      undefined,
      undefined,
      undefined,
      {
        reasoning: 'high',
        maxTokens: 12_288,
        openRouterProviderHint: { only: ['PinnedProvider'] },
      }
    );

    await provider.translate({
      sourceText: '短い本文',
      sourceLanguage: 'ja',
      targetLanguage: 'ko',
    });

    const body = JSON.parse((vi.mocked(fetch).mock.calls[0][1] as RequestInit).body as string);
    expect(body.max_tokens).toBe(12_288);
    expect(mocks.resolveWorkloadProfile).not.toHaveBeenCalled();
    expect(mocks.buildOpenRouterRoutingBodyForPolicy).toHaveBeenCalledWith({
      reasoning: 'high',
      providerHint: { only: ['PinnedProvider'] },
    });
  });
});
