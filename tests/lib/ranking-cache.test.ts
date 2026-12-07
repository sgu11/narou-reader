import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';

const redisMock = vi.hoisted(() => ({
  isRedisConfigured: vi.fn(),
  getRedisClient: vi.fn(),
}));

vi.mock('@/lib/redis/client', () => ({
  isRedisConfigured: redisMock.isRedisConfigured,
  getRedisClient: redisMock.getRedisClient,
}));

vi.mock('@/lib/logger', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const { getCachedRanking } = await import('@/lib/ranking-cache');

interface TestMeta {
  lastFetchedAt: string | null;
  latencyMs: number | null;
  cacheHit: boolean | null;
  upstreamStatus: number | null;
}
interface TestSection {
  site: string;
  status: 'ok';
  errorMessage: string | null;
  items: unknown[];
  meta: TestMeta;
}
interface TestPayload {
  sections: TestSection[];
  period: string;
  scope: string;
}

function makePayload(cacheHit: boolean | null): TestPayload {
  return {
    sections: [
      {
        site: 'syosetu',
        status: 'ok',
        errorMessage: null,
        items: [],
        meta: {
          lastFetchedAt: '2026-07-20T00:00:00.000Z',
          latencyMs: 1500,
          cacheHit,
          upstreamStatus: null,
        },
      },
    ],
    period: 'daily',
    scope: 'syosetu',
  };
}

describe('getCachedRanking — section meta cacheHit stamping', () => {
  beforeEach(() => {
    redisMock.isRedisConfigured.mockReset();
    redisMock.getRedisClient.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('bypasses the cache entirely when Redis is disabled (local dev / tests)', async () => {
    redisMock.isRedisConfigured.mockReturnValue(false);
    const fetcher = vi.fn(async () => makePayload(null));

    const result = (await getCachedRanking('test-key', fetcher)) as TestPayload;

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(result.sections[0].meta.cacheHit).toBeNull();
  });

  it('returns the cached payload verbatim on a hit (already stamped true at write time)', async () => {
    redisMock.isRedisConfigured.mockReturnValue(true);
    const cachedPayload = makePayload(true);
    redisMock.getRedisClient.mockResolvedValue({
      get: vi.fn().mockResolvedValue(JSON.stringify(cachedPayload)),
      set: vi.fn().mockResolvedValue('OK'),
    });
    const fetcher = vi.fn();

    const result = (await getCachedRanking('test-key', fetcher)) as TestPayload;

    expect(fetcher).not.toHaveBeenCalled();
    expect(result.sections[0].meta.cacheHit).toBe(true);
  });

  it('marks fresh fetch cacheHit=false and writes a true-stamped copy to Redis', async () => {
    redisMock.isRedisConfigured.mockReturnValue(true);
    const persisted: string[] = [];
    redisMock.getRedisClient.mockResolvedValue({
      get: vi.fn().mockResolvedValue(null),
      set: vi.fn().mockImplementation(async (_key: string, value: string) => {
        persisted.push(value);
        return 'OK';
      }),
    });
    const fetcher = vi.fn(async () => makePayload(null));

    const result = (await getCachedRanking('test-key', fetcher)) as TestPayload;

    expect(result.sections[0].meta.cacheHit).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(1);

    expect(persisted).toHaveLength(1);
    const persistedPayload = JSON.parse(persisted[0]!) as TestPayload;
    expect(persistedPayload.sections[0].meta.cacheHit).toBe(true);
  });

  it('coalesces concurrent cache misses for the same key', async () => {
    redisMock.isRedisConfigured.mockReturnValue(true);
    redisMock.getRedisClient.mockResolvedValue({
      get: vi.fn().mockResolvedValue(null),
      set: vi.fn().mockResolvedValue('OK'),
    });

    let resolveFetch!: (payload: TestPayload) => void;
    const fetcher = vi.fn(
      () =>
        new Promise<TestPayload>((resolve) => {
          resolveFetch = resolve;
        })
    );

    const first = getCachedRanking('singleflight-key', fetcher);
    const second = getCachedRanking('singleflight-key', fetcher);
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));

    resolveFetch(makePayload(null));
    await expect(Promise.all([first, second])).resolves.toHaveLength(2);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('leaves non-section payloads (legacy flat items) structurally untouched', async () => {
    redisMock.isRedisConfigured.mockReturnValue(true);
    const legacyPayload = {
      items: [{ rank: 1, ncode: 'n1234ab', title: 'x' }],
      period: 'daily',
    };
    redisMock.getRedisClient.mockResolvedValue({
      get: vi.fn().mockResolvedValue(null),
      set: vi.fn().mockResolvedValue('OK'),
    });
    const fetcher = vi.fn(async () => structuredClone(legacyPayload));

    const result = await getCachedRanking('legacy-key', fetcher);

    expect(result).toEqual(legacyPayload);
  });

  it('falls through to refetch when cached JSON is corrupt', async () => {
    redisMock.isRedisConfigured.mockReturnValue(true);
    const fetcher = vi.fn(async () => makePayload(null));
    redisMock.getRedisClient.mockResolvedValue({
      get: vi.fn().mockResolvedValue('{not valid json'),
      set: vi.fn().mockResolvedValue('OK'),
    });

    const result = (await getCachedRanking('test-key', fetcher)) as TestPayload;

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(result.sections[0].meta.cacheHit).toBe(false);
  });

  it('stamps cacheHit on top-level section arrays (GET /api/ranking sections cache shape)', async () => {
    redisMock.isRedisConfigured.mockReturnValue(true);
    const persisted: string[] = [];
    redisMock.getRedisClient.mockResolvedValue({
      get: vi.fn().mockResolvedValue(null),
      set: vi.fn().mockImplementation(async (_key: string, value: string) => {
        persisted.push(value);
        return 'OK';
      }),
    });
    const fetcher = vi.fn(async () => makePayload(null).sections);

    const result = await getCachedRanking('sections-array-key', fetcher);

    expect(result[0]!.meta.cacheHit).toBe(false);
    expect(persisted).toHaveLength(1);
    const persistedSections = JSON.parse(persisted[0]!) as TestSection[];
    expect(persistedSections[0]!.meta.cacheHit).toBe(true);
  });

  it('stamps cacheHit=true on Redis read hits even for legacy un-stamped section arrays', async () => {
    redisMock.isRedisConfigured.mockReturnValue(true);
    const legacyCached = makePayload(false).sections;
    redisMock.getRedisClient.mockResolvedValue({
      get: vi.fn().mockResolvedValue(JSON.stringify(legacyCached)),
      set: vi.fn().mockResolvedValue('OK'),
    });
    const fetcher = vi.fn();

    const result = await getCachedRanking<TestSection[]>('legacy-sections-array', fetcher);

    expect(fetcher).not.toHaveBeenCalled();
    expect(result[0]!.meta.cacheHit).toBe(true);
  });
});
