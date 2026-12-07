import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/novels/[novelId]/bulk-translate/route';
import { listUntranslatedEpisodes } from '@/modules/translation/application/untranslated-episodes';
import { requestMissingTranslation } from '@/modules/translation/application/request-translation';
import { createTranslationSession } from '@/modules/translation/application/translation-sessions';

vi.mock('@/lib/db/client', () => ({ getDb: vi.fn() }));
vi.mock('@/lib/rate-limit', () => ({ rateLimit: vi.fn() }));
vi.mock('@/lib/request-dedupe', () => ({
  acquireRequestDeduplicationLock: vi.fn(async () => ({ acquired: true })),
}));
vi.mock('@/modules/translation/application/untranslated-episodes', () => ({
  listUntranslatedEpisodes: vi.fn(),
}));
vi.mock('@/modules/translation/application/request-translation', () => ({
  requestMissingTranslation: vi.fn(),
  EpisodeAlreadyScheduledError: class extends Error {},
}));
vi.mock('@/modules/translation/application/translation-sessions', () => ({
  createTranslationSession: vi.fn(),
  ActiveTranslationSessionError: class extends Error {},
  NoUntranslatedEpisodesError: class extends Error {},
}));
const novelId = '00000000-0000-4000-8000-000000000006';
const call = (limit: string) =>
  POST(new NextRequest('https://test.invalid/path?limit=' + limit), {
    params: Promise.resolve({ novelId }),
  });
describe('quantity-based translation admission', () => {
  beforeEach(() => vi.clearAllMocks());
  it.each(['0', '-1', '3.5', '51', 'abc', ''])(
    'rejects invalid quantity %j before looking up episodes',
    async (limit) => {
      expect((await call(limit)).status).toBe(400);
      expect(listUntranslatedEpisodes).not.toHaveBeenCalled();
    }
  );
  it('reports only in-lock admissions if other requests claimed episodes concurrently', async () => {
    vi.mocked(listUntranslatedEpisodes).mockResolvedValue([
      { id: 'e1', episodeNumber: 1 },
      { id: 'e3', episodeNumber: 3 },
    ]);
    vi.mocked(createTranslationSession).mockResolvedValue({
      sessionId: 's',
      modelName: 'm',
      provider: 'p',
      total: 1,
    });
    const r = await call('7');
    expect(r.status).toBe(202);
    expect(createTranslationSession).toHaveBeenCalledWith(novelId, { missingLimit: 7 });
    expect(await r.json()).toMatchObject({ queued: 1, total: 1 });
  });
  it('credits no additions for a singleton concurrently translated by another request', async () => {
    vi.mocked(listUntranslatedEpisodes).mockResolvedValue([{ id: 'e1', episodeNumber: 1 }]);
    vi.mocked(requestMissingTranslation).mockResolvedValue({
      translationId: 't',
      status: 'available',
      reused: true,
    });
    const r = await call('1');
    expect(requestMissingTranslation).toHaveBeenCalledWith('e1');
    expect(await r.json()).toEqual({ queued: 0, total: 0, reused: true });
  });
});
