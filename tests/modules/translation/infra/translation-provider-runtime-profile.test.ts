import { beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '@/lib/env';

const mocks = vi.hoisted(() => ({
  deepSeekArgs: [] as unknown[],
  openRouterArgs: [] as unknown[],
}));

vi.mock('@/lib/env', () => ({
  env: {
    TRANSLATION_PROVIDER: 'cpa',
    DEEPSEEK_API_KEY: 'deepseek-key',
    OPENROUTER_API_KEY: 'openrouter-key',
  },
}));

vi.mock('@/modules/translation/infra/deepseek-provider', () => ({
  DeepSeekProvider: class {
    readonly provider = 'deepseek-native';
    readonly modelName = 'deepseek/deepseek-v4';
    constructor(...args: unknown[]) {
      mocks.deepSeekArgs = args;
    }
    async translate() {
      throw new Error('not used');
    }
  },
}));

vi.mock('@/modules/translation/infra/openrouter-provider', () => ({
  OpenRouterProvider: class {
    readonly provider = 'openrouter';
    readonly modelName = 'google/gemini-2.5-flash';
    constructor(...args: unknown[]) {
      mocks.openRouterArgs = args;
    }
    async translate() {
      throw new Error('not used');
    }
  },
}));

import { createTranslationProvider } from '@/modules/translation/infra/translation-provider-factory';

const runtimeProfile = {
  reasoning: 'high' as const,
  maxTokens: 12_288,
  openRouterProviderHint: { only: ['PinnedProvider'] },
};

describe('createTranslationProvider runtime profile', () => {
  beforeEach(() => {
    mocks.deepSeekArgs = [];
    mocks.openRouterArgs = [];
  });

  it('forwards frozen policy to native DeepSeek providers', () => {
    env.TRANSLATION_PROVIDER = 'deepseek-native';
    createTranslationProvider('deepseek/deepseek-v4', undefined, undefined, {
      providerKind: 'deepseek-native',
      runtimeProfile,
    });

    expect(mocks.deepSeekArgs[6]).toEqual(runtimeProfile);
  });

  it('forwards frozen policy to OpenRouter providers', () => {
    env.TRANSLATION_PROVIDER = 'openrouter';
    createTranslationProvider('google/gemini-2.5-flash', undefined, undefined, {
      providerKind: 'openrouter',
      runtimeProfile,
    });

    expect(mocks.openRouterArgs[5]).toEqual(runtimeProfile);
  });

  it('blocks an old job from opening a provider disabled by the instance', () => {
    env.TRANSLATION_PROVIDER = 'opencode-go';
    expect(() =>
      createTranslationProvider('google/gemini-2.5-flash', undefined, undefined, {
        providerKind: 'openrouter',
        runtimeProfile,
      })
    ).toThrow('disabled on this instance');
    expect(mocks.openRouterArgs).toEqual([]);
  });
});
