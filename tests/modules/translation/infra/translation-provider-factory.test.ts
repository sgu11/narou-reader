import { describe, expect, it } from 'vitest';
import { resolveProviderKind } from '@/modules/translation/infra/translation-provider-factory';

describe('resolveProviderKind', () => {
  it('routes deepseek models to the native DeepSeek provider when a native key exists', () => {
    expect(
      resolveProviderKind({
        modelName: 'deepseek/deepseek-v4-flash',
        deepSeekApiKey: 'sk-ds',
        openRouterApiKey: 'sk-or',
      })
    ).toBe('deepseek-native');
  });

  it('keeps OpenRouter as secondary fallback for deepseek models without a native key', () => {
    expect(
      resolveProviderKind({
        modelName: 'deepseek/deepseek-v4-flash',
        openRouterApiKey: 'sk-or',
      })
    ).toBe('openrouter');
  });

  it('routes non-deepseek models to OpenRouter', () => {
    expect(
      resolveProviderKind({
        modelName: 'google/gemini-2.5-flash-lite',
        deepSeekApiKey: 'sk-ds',
        openRouterApiKey: 'sk-or',
      })
    ).toBe('openrouter');
  });

  it('routes raw CPA aliases to CPA when its key is configured', () => {
    expect(
      resolveProviderKind({
        modelName: 'muse-spark-1.3-contributor',
        openRouterApiKey: 'sk-or',
        cpaApiKey: 'sk-cpa',
      })
    ).toBe('cpa');
  });

  it('does not send vendor-qualified OpenRouter ids to CPA', () => {
    expect(
      resolveProviderKind({
        modelName: 'google/gemini-2.5-flash-lite',
        openRouterApiKey: 'sk-or',
        cpaApiKey: 'sk-cpa',
      })
    ).toBe('openrouter');
  });

  it('honors an explicit OpenRouter preference even for a raw alias', () => {
    expect(
      resolveProviderKind({
        modelName: 'raw-provider-alias',
        openRouterApiKey: 'sk-or',
        cpaApiKey: 'sk-cpa',
        providerPreference: 'openrouter',
      })
    ).toBe('openrouter');
  });

  it('fails closed when an explicitly selected CPA route has no key', () => {
    expect(() =>
      resolveProviderKind({
        modelName: 'gpt-5.6-sol',
        openRouterApiKey: 'sk-or',
        providerPreference: 'cpa',
      })
    ).toThrow('CPA_KEY is not configured');
  });
});
