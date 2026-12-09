import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from '@/app/api/v2/library/index/route';
import { getLibraryIndex } from '@/modules/v2/application/get-library-index';
import { v2LibraryIndexResponseSchema } from '@/modules/v2/api/schemas';

vi.mock('@/modules/v2/application/get-library-index', () => ({ getLibraryIndex: vi.fn() }));

const index = {
  items: [],
  continueReading: null,
  filterCounts: { all: 0, reading: 0, new: 0, pending: 0, completed: 0 },
};
const url = 'http://localhost/api/v2/library/index';

describe('GET /api/v2/library/index', () => {
  beforeEach(() => {
    vi.mocked(getLibraryIndex).mockReset().mockResolvedValue(index);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-07T01:00:00Z'));
  });
  afterEach(() => vi.useRealTimers());

  it('serves a validated body with a private, revalidatable weak ETag', async () => {
    const response = await GET(new Request(url));
    expect(response.status).toBe(200);
    expect(response.headers.get('etag')).toMatch(/^W\/"[\w-]+"$/);
    expect(response.headers.get('cache-control')).toBe('private, no-cache');
    expect(response.headers.get('vary')).toBe('Cookie');
    expect(v2LibraryIndexResponseSchema.parse(await response.json())).toEqual({
      ...index,
      generatedAt: '2026-12-07T01:00:00.000Z',
    });
  });

  it('reuses a validator after generatedAt changes and supports weak comparison and lists', async () => {
    const etag = (await GET(new Request(url))).headers.get('etag')!;
    vi.setSystemTime(new Date('2026-12-07T02:00:00Z'));

    for (const condition of [etag, etag.slice(2), `W/"unrelated,value", ${etag}`, '*']) {
      const response = await GET(new Request(url, { headers: { 'If-None-Match': condition } }));
      expect(response.status).toBe(304);
      expect(response.headers.get('etag')).toBe(etag);
      expect(response.headers.get('vary')).toBe('Cookie');
      expect(await response.text()).toBe('');
    }
  });

  it('returns a fresh body and validator when the index changes', async () => {
    const etag = (await GET(new Request(url))).headers.get('etag')!;
    vi.mocked(getLibraryIndex).mockResolvedValue({
      ...index,
      filterCounts: { ...index.filterCounts, new: 1 },
    });
    const response = await GET(new Request(url, { headers: { 'If-None-Match': etag } }));

    expect(response.status).toBe(200);
    expect(response.headers.get('etag')).not.toBe(etag);
    expect((await response.json()).filterCounts.new).toBe(1);
  });
});
