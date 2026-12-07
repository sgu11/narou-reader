import { getRedisClient, isRedisConfigured } from '@/lib/redis/client';
import { logger } from '@/lib/logger';

const KEY_PREFIX = 'shosetu:ranking:v2';
const DEFAULT_TTL_SECONDS = 300;
const inFlightByKey = new Map<string, Promise<unknown>>();

/** Section cacheHit values are true for a hit, false for a Redis miss, and unchanged without Redis. */
export async function getCachedRanking<T>(
  cacheKey: string,
  fetcher: () => Promise<T>,
  ttlSeconds: number = DEFAULT_TTL_SECONDS
): Promise<T> {
  if (!isRedisConfigured()) {
    return fetcher();
  }

  const redisKey = `${KEY_PREFIX}:${cacheKey}`;

  try {
    const client = await getRedisClient();
    const cached = await client.get(redisKey);
    if (cached) {
      try {
        const parsed = JSON.parse(cached) as T;
        markCacheHitOnSections(parsed, true);
        return parsed;
      } catch {}
    }
  } catch (err) {
    logger.warn('ranking cache read failed (non-fatal)', {
      cacheKey,
      err: err instanceof Error ? err.message : String(err),
    });
  }

  const existingFlight = inFlightByKey.get(redisKey);
  if (existingFlight) {
    return existingFlight as Promise<T>;
  }

  const flight = fetchAndCache(redisKey, cacheKey, fetcher, ttlSeconds);
  inFlightByKey.set(redisKey, flight);

  try {
    return await flight;
  } finally {
    if (inFlightByKey.get(redisKey) === flight) {
      inFlightByKey.delete(redisKey);
    }
  }
}

async function fetchAndCache<T>(
  redisKey: string,
  cacheKey: string,
  fetcher: () => Promise<T>,
  ttlSeconds: number
): Promise<T> {
  const fresh = await fetcher();

  markCacheHitOnSections(fresh, false);
  const rankingForCache = structuredCloneSafe(fresh);
  stampCacheHitOnSections(rankingForCache);

  try {
    const client = await getRedisClient();
    await client.set(redisKey, JSON.stringify(rankingForCache), { EX: ttlSeconds });
  } catch (err) {
    logger.warn('ranking cache write failed (non-fatal)', {
      cacheKey,
      err: err instanceof Error ? err.message : String(err),
    });
  }

  return fresh;
}

function markCacheHitOnSections<T>(value: T, hit: boolean): void {
  if (!value || typeof value !== 'object') return;
  const sections = Array.isArray(value) ? value : (value as Record<string, unknown>).sections;
  if (!Array.isArray(sections)) return;
  for (const sec of sections) {
    if (!sec || typeof sec !== 'object') continue;
    const meta = (sec as { meta?: Record<string, unknown> }).meta;
    if (!meta || typeof meta !== 'object') continue;
    meta.cacheHit = hit;
  }
}

function structuredCloneSafe<T>(value: T): T {
  if (typeof structuredClone === 'function') {
    return structuredClone(value);
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

function stampCacheHitOnSections<T>(value: T): void {
  markCacheHitOnSections(value, true);
}
