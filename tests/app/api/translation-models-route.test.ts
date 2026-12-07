import { env } from '@/lib/env';
import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getTranslationModelCatalog: vi.fn(),
  rateLimit: vi.fn(),
}));

vi.mock('@/modules/translation/infra/model-catalog', () => ({
  getTranslationModelCatalog: mocks.getTranslationModelCatalog,
}));
vi.mock('@/lib/rate-limit', () => ({ rateLimit: mocks.rateLimit }));

import { GET } from '@/app/api/translation-models/route';

const originalProvider = env.TRANSLATION_PROVIDER;
afterEach(() => {
  env.TRANSLATION_PROVIDER = originalProvider;
});

describe('GET /api/translation-models', () => {
  it.each(['cpa', 'opencode-go'] as const)(
    'limits the default catalog to the configured provider %s',
    async (provider) => {
      env.TRANSLATION_PROVIDER = provider;
      mocks.rateLimit.mockResolvedValue(null);
      mocks.getTranslationModelCatalog.mockResolvedValue([
        { id: `${provider}/deepseek`, name: 'DeepSeek' },
      ]);

      const response = await GET(new NextRequest('http://localhost/api/translation-models'));

      expect(response.status).toBe(200);
      expect(mocks.getTranslationModelCatalog).toHaveBeenCalledWith(provider);
      await expect(response.json()).resolves.toEqual({
        provider,
        models: [{ id: `${provider}/deepseek`, name: 'DeepSeek' }],
      });
    }
  );

  it.each(['auto', 'cpa', 'unknown'])(
    'rejects %s before touching the catalog',
    async (provider) => {
      env.TRANSLATION_PROVIDER = 'opencode-go';
      mocks.rateLimit.mockResolvedValue(null);
      mocks.getTranslationModelCatalog.mockReset();

      const response = await GET(
        new NextRequest(`http://localhost/api/translation-models?provider=${provider}`)
      );

      expect(response.status).toBe(400);
      expect(mocks.getTranslationModelCatalog).not.toHaveBeenCalled();
    }
  );
});
