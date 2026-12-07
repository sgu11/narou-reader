import { env } from '@/lib/env';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  validateOpenRouterReasoningProfile: vi.fn(),
}));

vi.mock('@/lib/env', () => ({
  env: {
    TRANSLATION_PROVIDER: 'cpa',
    DEEPSEEK_API_KEY: 'deepseek-key',
    OPENROUTER_API_KEY: 'openrouter-key',
  },
}));

vi.mock('@/modules/translation/infra/model-catalog', () => ({
  validateOpenRouterReasoningProfile: mocks.validateOpenRouterReasoningProfile,
}));

vi.mock('@/modules/translation/infra/openrouter-provider', () => ({
  OpenRouterProvider: class {},
}));

vi.mock('@/modules/translation/infra/deepseek-provider', () => ({
  DeepSeekProvider: class {},
}));

import { validateFrozenTranslationRuntimeProfile } from '@/modules/translation/infra/translation-provider-factory';

describe('frozen translation runtime profile validation', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('delegates an OpenRouter-backed frozen policy to the generic capability validator', async () => {
    env.TRANSLATION_PROVIDER = 'openrouter';
    mocks.validateOpenRouterReasoningProfile.mockResolvedValue({ status: 'validated' });

    await expect(
      validateFrozenTranslationRuntimeProfile({
        modelName: 'vendor/mandatory-reasoner',
        providerKind: 'openrouter',
        runtimeProfile: { reasoning: 'off' },
      })
    ).resolves.toEqual({ status: 'validated' });
    expect(mocks.validateOpenRouterReasoningProfile).toHaveBeenCalledWith({
      modelName: 'vendor/mandatory-reasoner',
      reasoning: 'off',
      workload: 'translate',
    });
  });

  it('does not apply OpenRouter metadata to native DeepSeek', async () => {
    env.TRANSLATION_PROVIDER = 'deepseek-native';
    await expect(
      validateFrozenTranslationRuntimeProfile({
        modelName: 'deepseek/deepseek-v4-flash',
        providerKind: 'deepseek-native',
        runtimeProfile: { reasoning: 'off' },
      })
    ).resolves.toEqual({ status: 'not-applicable' });
    expect(mocks.validateOpenRouterReasoningProfile).not.toHaveBeenCalled();
  });

  it('rejects a CPA GPT-5.6 translation profile that falsely requests reasoning off', async () => {
    env.TRANSLATION_PROVIDER = 'cpa';
    await expect(
      validateFrozenTranslationRuntimeProfile({
        modelName: 'gpt-5.6-sol',
        providerKind: 'cpa',
        runtimeProfile: { reasoning: 'off' },
      })
    ).rejects.toThrow('requires reasoning');
  });

  it('accepts a CPA GPT-5.6 translation profile with explicit reasoning', async () => {
    env.TRANSLATION_PROVIDER = 'cpa';
    await expect(
      validateFrozenTranslationRuntimeProfile({
        modelName: 'gpt-5.6-luna',
        providerKind: 'cpa',
        runtimeProfile: { reasoning: 'low' },
      })
    ).resolves.toEqual({ status: 'validated' });
  });
});
