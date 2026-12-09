import { NextRequest } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { GET } from '@/app/api/ranking/route';
import { getRanking } from '@/modules/catalog/application/get-ranking';
import { getRankingSections } from '@/modules/catalog/application/get-ranking-sections';

vi.mock('@/modules/catalog/application/get-ranking', () => ({
  getRanking: vi.fn(async () => []),
}));
vi.mock('@/modules/catalog/application/get-ranking-sections', () => ({
  getRankingSections: vi.fn(async () => []),
}));
vi.mock('@/modules/identity/application/profiles', () => ({
  resolveActiveProfileContext: async () => null,
}));
vi.mock('@/modules/catalog/application/adult-context', () => ({
  resolveAdultContext: async () => null,
}));
vi.mock('@/lib/rate-limit', () => ({ rateLimit: async () => null }));
vi.mock('@/lib/ranking-cache', () => ({
  getCachedRanking: (_key: string, load: () => unknown) => load(),
}));
vi.mock('@/lib/translate-cache', () => ({ lookupCachedTranslations: async () => new Map() }));

beforeEach(() => vi.clearAllMocks());

it.each([
  ['', 20],
  ['&limit=100', 100],
  ['&limit=500', 100],
])('loads the requested section depth within the browse cap (%s)', async (query, limit) => {
  const response = await GET(
    new NextRequest(`http://localhost/api/ranking?format=sections${query}`)
  );
  expect(response.ok).toBe(true);
  expect(response.headers.get('Cache-Control')).toBe('private, no-cache');
  expect(await response.json()).toMatchObject({ sections: [] });
  expect(getRankingSections).toHaveBeenCalledWith({
    scope: 'syosetu',
    period: 'daily',
    limit,
    ctx: null,
  });
});

it('retains the legacy flat response and its limit', async () => {
  const response = await GET(new NextRequest('http://localhost/api/ranking?limit=100'));
  expect(response.ok).toBe(true);
  expect(await response.json()).toMatchObject({ items: [] });
  expect(getRanking).toHaveBeenCalledWith('daily', 50);
  expect(getRankingSections).not.toHaveBeenCalled();
});
