import { afterAll, afterEach, expect, it, vi } from 'vitest';
import { getCpaModels, isKnownCpaModel } from '@/lib/cpa/models-cache';
import { env } from '@/lib/env';
import { resolveChatCompletionEndpoint } from '@/modules/translation/infra/chat-completion';
import { CpaProvider } from '@/modules/translation/infra/cpa-provider';

const { acquireLock } = vi.hoisted(() => {
  vi.stubEnv('CPA_API_URL', undefined);
  return { acquireLock: vi.fn() };
});

vi.mock('@/lib/request-dedupe', () => ({
  acquireRequestDeduplicationLock: acquireLock,
  releaseRequestDeduplicationLock: vi.fn(),
}));

afterAll(() => vi.unstubAllEnvs());

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const endpoint = {
  providerKind: 'cpa' as const,
  modelName: 'muse-spark-1.3-contributor',
  cpaApiKey: 'fixture-key',
  deepSeekApiUrl: 'https://deepseek.example.com',
};

it.each([undefined, '', '   '])(
  'requires an explicit CPA URL for chat completions',
  (cpaApiUrl) => {
    expect(() => resolveChatCompletionEndpoint({ ...endpoint, cpaApiUrl })).toThrow(
      'CPA_API_URL is not configured'
    );
  }
);

it('selects the model endpoint under the configured CPA base URL', () => {
  expect(
    resolveChatCompletionEndpoint({
      ...endpoint,
      cpaApiUrl: ' https://cpa.example.com/v1/ ',
    })
  ).toMatchObject({ provider: 'cpa', url: 'https://cpa.example.com/v1/responses' });
});

it('fails episode translation before any fetch or retry when the CPA URL is absent', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const provider = new CpaProvider('fixture-key', endpoint.modelName);

  await expect(
    provider.translate({
      sourceLanguage: 'ja',
      targetLanguage: 'ko',
      sourceText: 'こんばんは。',
    })
  ).rejects.toThrow('CPA_API_URL is not configured');
  expect(fetch).not.toHaveBeenCalled();
});

it('reports the catalog unavailable without touching the cache lock or network', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);

  expect(env.CPA_API_URL).toBe('');
  await expect(getCpaModels()).resolves.toEqual([]);
  await expect(getCpaModels({ forceRefresh: true })).resolves.toEqual([]);
  await expect(isKnownCpaModel(endpoint.modelName)).resolves.toBe(false);
  expect(acquireLock).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});
