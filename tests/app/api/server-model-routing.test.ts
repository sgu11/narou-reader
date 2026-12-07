import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  rateLimit: vi.fn(),
  translateTexts: vi.fn(),
  registerNovel: vi.fn(),
}));

vi.mock('@/lib/rate-limit', () => ({ rateLimit: mocks.rateLimit }));
vi.mock('@/lib/translate-cache', () => ({ translateTexts: mocks.translateTexts }));
vi.mock('@/modules/catalog/application/register-novel', () => ({
  registerNovel: mocks.registerNovel,
}));

import { POST as translateRankingTitles } from '@/app/api/ranking/translate-titles/route';
import { POST as registerNovelRoute } from '@/app/api/novels/register/route';

describe('server model routing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.rateLimit.mockResolvedValue(null);
  });

  it('routes ranking title cache misses without a profile model override', async () => {
    mocks.translateTexts.mockResolvedValue(new Map([['題名', '제목']]));
    const response = await translateRankingTitles(
      new Request('http://local/api', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ titles: ['題名'] }),
      }) as never
    );

    expect(response.status).toBe(200);
    expect(mocks.translateTexts).toHaveBeenCalledWith(['題名']);
  });

  it('routes new novel metadata without a profile model override', async () => {
    mocks.registerNovel.mockResolvedValue({ isNew: true, novel: { id: 'novel-1' } });
    const response = await registerNovelRoute(
      new Request('http://local/api', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ input: 'n1234ab' }),
      }) as never
    );

    expect(response.status).toBe(201);
    expect(mocks.registerNovel).toHaveBeenCalledWith('n1234ab', 'syosetu');
  });
});
