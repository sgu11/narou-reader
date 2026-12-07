import { env, requireCpaApiUrl } from '@/lib/env';
import { logger } from '@/lib/logger';
import {
  acquireRequestDeduplicationLock,
  releaseRequestDeduplicationLock,
} from '@/lib/request-dedupe';
import { getRedisClient, isRedisConfigured } from '@/lib/redis/client';

const CACHE_KEY = 'shosetu:cpa:models:v1';
const CACHE_TTL_SECONDS = 5 * 60;
const FETCH_LOCK_TTL_MS = 15_000;

export interface CpaModel {
  id: string;
  name: string;
  owner: string | null;
  contextLength: number | null;
  promptPrice: null;
  completionPrice: null;
}

interface CpaApiModel {
  id?: unknown;
  name?: unknown;
  owned_by?: unknown;
  context_length?: unknown;
  context_window?: unknown;
}

interface CachedModelsPayload {
  fetchedAt: string;
  models: CpaModel[];
}

let memoryCache: CachedModelsPayload | null = null;

function isFresh(payload: CachedModelsPayload): boolean {
  return Date.now() - new Date(payload.fetchedAt).getTime() < CACHE_TTL_SECONDS * 1000;
}

export function isCpaTextModelId(modelId: string): boolean {
  return !/(?:^|[-_/])(image|video)(?:$|[-_/])/i.test(modelId);
}

export function normalizeCpaModel(model: CpaApiModel): CpaModel | null {
  const id = typeof model.id === 'string' ? model.id.trim() : '';
  if (!id || !isCpaTextModelId(id)) return null;
  const contextLength = [model.context_length, model.context_window].find(
    (value) => typeof value === 'number' && Number.isFinite(value)
  );
  return {
    id,
    name: typeof model.name === 'string' && model.name.trim() ? model.name.trim() : id,
    owner:
      typeof model.owned_by === 'string' && model.owned_by.trim() ? model.owned_by.trim() : null,
    contextLength: typeof contextLength === 'number' ? contextLength : null,
    promptPrice: null,
    completionPrice: null,
  };
}

async function readCache(): Promise<CachedModelsPayload | null> {
  if (memoryCache && isFresh(memoryCache)) return memoryCache;
  if (!isRedisConfigured()) return memoryCache;
  try {
    const redis = await getRedisClient();
    const raw = await redis.get(CACHE_KEY);
    if (!raw) return memoryCache;
    const parsed = JSON.parse(raw) as CachedModelsPayload;
    if (!Array.isArray(parsed.models) || typeof parsed.fetchedAt !== 'string') {
      return memoryCache;
    }
    memoryCache = parsed;
    return parsed;
  } catch (error) {
    logger.warn('Failed to read CPA models cache', {
      error: error instanceof Error ? error.message : 'Unknown error',
    });
    return memoryCache;
  }
}

async function writeCache(payload: CachedModelsPayload): Promise<void> {
  memoryCache = payload;
  if (!isRedisConfigured()) return;
  try {
    const redis = await getRedisClient();
    await redis.set(CACHE_KEY, JSON.stringify(payload), { EX: CACHE_TTL_SECONDS });
  } catch (error) {
    logger.warn('Failed to write CPA models cache', {
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
}

async function fetchModels(): Promise<CachedModelsPayload> {
  if (!env.CPA_KEY) throw new Error('CPA_KEY is not configured');
  const response = await fetch(`${requireCpaApiUrl(env.CPA_API_URL)}/models`, {
    signal: AbortSignal.timeout(15_000),
    headers: { Authorization: `Bearer ${env.CPA_KEY}` },
  });
  if (!response.ok) {
    throw new Error(`CPA models API error ${response.status}`);
  }
  const data = (await response.json()) as { data?: unknown };
  const rows = Array.isArray(data.data) ? (data.data as CpaApiModel[]) : [];
  const models = rows
    .map(normalizeCpaModel)
    .filter((model): model is CpaModel => model !== null)
    .sort((left, right) => left.name.localeCompare(right.name));
  return { fetchedAt: new Date().toISOString(), models };
}

export async function getCpaModels(options?: {
  forceRefresh?: boolean;
  allowStale?: boolean;
}): Promise<CpaModel[]> {
  if (!env.CPA_API_URL) return [];

  const cached = options?.forceRefresh ? null : await readCache();
  if (cached && isFresh(cached)) return cached.models;

  const lock = await acquireRequestDeduplicationLock({
    scope: 'cpa-models-refresh',
    ttlMs: FETCH_LOCK_TTL_MS,
  });
  if (!lock.acquired) {
    if (cached && options?.allowStale !== false) return cached.models;
    await new Promise((resolve) => setTimeout(resolve, 250));
    const secondRead = await readCache();
    if (secondRead) return secondRead.models;
  }

  try {
    const payload = await fetchModels();
    await writeCache(payload);
    return payload.models;
  } catch (error) {
    if (cached && options?.allowStale !== false) {
      logger.warn('Serving stale CPA model cache after refresh failure', {
        error: error instanceof Error ? error.message : 'Unknown error',
      });
      return cached.models;
    }
    throw error;
  } finally {
    if (lock.acquired) {
      await releaseRequestDeduplicationLock({ key: lock.key, token: lock.token });
    }
  }
}

export async function isKnownCpaModel(modelName: string): Promise<boolean> {
  const models = await getCpaModels();
  return models.some((model) => model.id === modelName);
}
