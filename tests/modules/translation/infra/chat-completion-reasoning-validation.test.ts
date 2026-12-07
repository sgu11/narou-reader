import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  buildOpenRouterRoutingBody: vi.fn(),
  resolveWorkloadProfile: vi.fn(),
  validateOpenRouterReasoningProfile: vi.fn(),
  resolveProviderKind: vi.fn(),
  recordOpenRouterError: vi.fn(),
  recordLlmProviderError: vi.fn(),
}));

vi.mock('@/lib/env', () => ({
  env: {
    DEEPSEEK_API_KEY: undefined,
    OPENROUTER_API_KEY: 'openrouter-key',
    DEEPSEEK_API_URL: 'https://api.deepseek.test',
  },
  buildOpenRouterRoutingBody: mocks.buildOpenRouterRoutingBody,
  resolveWorkloadProfile: mocks.resolveWorkloadProfile,
}));

vi.mock('@/modules/translation/infra/model-catalog', () => ({
  validateOpenRouterReasoningProfile: mocks.validateOpenRouterReasoningProfile,
}));

vi.mock('@/modules/translation/infra/translation-provider-factory', () => ({
  resolveProviderKind: mocks.resolveProviderKind,
  requireInstanceProvider: () => 'openrouter',
}));

vi.mock('@/modules/translation/infra/deepseek-provider', () => ({
  buildDeepSeekReasoningBody: vi.fn(),
  normalizeDeepSeekUserId: vi.fn(),
}));

vi.mock('@/lib/ops-metrics', () => ({
  recordOpenRouterError: mocks.recordOpenRouterError,
  recordLlmProviderError: mocks.recordLlmProviderError,
}));

import { callChatCompletion } from '@/modules/translation/infra/chat-completion';

describe('callChatCompletion reasoning validation', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.resolveProviderKind.mockReturnValue('openrouter');
    mocks.resolveWorkloadProfile.mockReturnValue({ reasoning: 'off' });
    mocks.buildOpenRouterRoutingBody.mockReturnValue({ reasoning: { effort: 'none' } });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('fails before fetch when an OpenRouter model requires reasoning', async () => {
    mocks.validateOpenRouterReasoningProfile.mockRejectedValue(
      new Error('model requires reasoning')
    );
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      callChatCompletion({
        operation: 'summary',
        workload: 'summary',
        modelName: 'vendor/mandatory-reasoner',
        messages: [{ role: 'user', content: 'summarize' }],
        temperature: 0,
        maxTokens: 100,
      })
    ).rejects.toThrow('model requires reasoning');

    expect(fetchMock).not.toHaveBeenCalled();
    expect(mocks.validateOpenRouterReasoningProfile).toHaveBeenCalledWith({
      modelName: 'vendor/mandatory-reasoner',
      reasoning: 'off',
      workload: 'summary',
    });
  });
});
