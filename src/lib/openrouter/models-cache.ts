import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { recordOpenRouterError } from "@/lib/ops-metrics";
import { acquireRequestDeduplicationLock, releaseRequestDeduplicationLock } from "@/lib/request-dedupe";
import { getRedisClient, isRedisConfigured } from "@/lib/redis/client";

const CACHE_KEY = "shosetu:openrouter:models:v2";
const CACHE_TTL_SECONDS = 60 * 60;
const FETCH_LOCK_TTL_MS = 15_000;

interface CachedModelsPayload {
  fetchedAt: string;
  models: OpenRouterModel[];
}

export interface OpenRouterModelReasoningCapabilities {
  supportedEfforts: string[] | null;
  /** True when OpenRouter rejects an explicit `reasoning: { effort: none }`. */
  mandatory: boolean | null;
}

export interface OpenRouterModel {
  id: string;
  name: string;
  contextLength: number | null;
  promptPrice: string | null;
  completionPrice: string | null;
  cacheReadPrice?: string | null;
  cacheWritePrice?: string | null;
  /** Omitted when the upstream catalog has no reasoning metadata for a model. */
  reasoning?: OpenRouterModelReasoningCapabilities;
}

interface OpenRouterApiModel {
  id?: string;
  name?: string;
  context_length?: number;
  pricing?: {
    prompt?: string;
    completion?: string;
    input_cache_read?: string;
    input_cache_write?: string;
  };
  reasoning?: {
    supported_efforts?: unknown;
    mandatory?: unknown;
  };
}

let memoryCache: CachedModelsPayload | null = null;
let inflightRefresh: Promise<void> | null = null;

function isFresh(payload: CachedModelsPayload) {
  return Date.now() - new Date(payload.fetchedAt).getTime() < CACHE_TTL_SECONDS * 1000;
}

async function readCachedModels() {
  if (memoryCache && isFresh(memoryCache)) {
    return memoryCache;
  }

  if (!isRedisConfigured()) {
    return memoryCache;
  }

  try {
    const redis = await getRedisClient();
    const cached = await redis.get(CACHE_KEY);
    if (!cached) {
      return memoryCache;
    }

    const payload = JSON.parse(cached) as CachedModelsPayload;
    memoryCache = payload;
    return payload;
  } catch (error) {
    logger.warn("Failed to read OpenRouter models cache", {
      error: error instanceof Error ? error.message : "Unknown error",
    });
    return memoryCache;
  }
}

async function writeCachedModels(payload: CachedModelsPayload) {
  memoryCache = payload;

  if (!isRedisConfigured()) {
    return;
  }

  try {
    const redis = await getRedisClient();
    await redis.set(CACHE_KEY, JSON.stringify(payload), {
      EX: CACHE_TTL_SECONDS,
    });
  } catch (error) {
    logger.warn("Failed to write OpenRouter models cache", {
      error: error instanceof Error ? error.message : "Unknown error",
    });
  }
}

export function normalizeOpenRouterModel(model: OpenRouterApiModel): OpenRouterModel | null {
  const supportedEfforts = Array.isArray(model.reasoning?.supported_efforts)
    ? model.reasoning.supported_efforts.filter(
      (effort): effort is string => typeof effort === "string",
    )
    : null;
  const mandatory = typeof model.reasoning?.mandatory === "boolean"
    ? model.reasoning.mandatory
    : null;
  const reasoning = supportedEfforts !== null || mandatory !== null
    ? { supportedEfforts, mandatory }
    : undefined;

  const id = model.id ?? "";
  if (!id) return null;
  return {
    id,
    name: model.name ?? id,
    contextLength: typeof model.context_length === "number" ? model.context_length : null,
    promptPrice: model.pricing?.prompt ?? null,
    completionPrice: model.pricing?.completion ?? null,
    cacheReadPrice: model.pricing?.input_cache_read ?? null,
    cacheWritePrice: model.pricing?.input_cache_write ?? null,
    ...(reasoning ? { reasoning } : {}),
  };
}

async function fetchModelsFromApi() {
  if (!env.OPENROUTER_API_KEY) {
    throw new Error("OpenRouter API key not configured");
  }

  const response = await fetch("https://openrouter.ai/api/v1/models", {
    signal: AbortSignal.timeout(15_000),
    headers: {
      Authorization: `Bearer ${env.OPENROUTER_API_KEY}`,
    },
  });

  if (!response.ok) {
    await recordOpenRouterError("models", response.status);
    throw new Error(`OpenRouter API error ${response.status}`);
  }

  const data = await response.json();
  const models: OpenRouterApiModel[] = Array.isArray(data.data) ? data.data : [];

  const normalized = models
    .map((model: OpenRouterApiModel) => normalizeOpenRouterModel(model))
    .filter((model: OpenRouterModel | null): model is OpenRouterModel => model !== null)
    .sort((left: OpenRouterModel, right: OpenRouterModel) => left.name.localeCompare(right.name));

  return {
    fetchedAt: new Date().toISOString(),
    models: normalized,
  } satisfies CachedModelsPayload;
}

async function refreshModelsInBackground() {
  if (inflightRefresh) return inflightRefresh;

  inflightRefresh = (async () => {
    const lock = await acquireRequestDeduplicationLock({
      scope: "openrouter-models-refresh",
      ttlMs: FETCH_LOCK_TTL_MS,
    });
    if (!lock.acquired) return;

    try {
      const payload = await fetchModelsFromApi();
      await writeCachedModels(payload);
    } catch (error) {
      logger.warn("Background OpenRouter model refresh failed", {
        error: error instanceof Error ? error.message : "Unknown error",
      });
    } finally {
      await releaseRequestDeduplicationLock({
        key: lock.key,
        token: lock.token,
      });
    }
  })().finally(() => {
    inflightRefresh = null;
  });

  return inflightRefresh;
}

export async function prewarmOpenRouterModelsCache() {
  if (memoryCache || !isRedisConfigured()) return;
  await readCachedModels();
}

export async function getOpenRouterModels(options?: {
  forceRefresh?: boolean;
  allowStale?: boolean;
}) {
  const allowStale = options?.allowStale ?? true;
  const cached = options?.forceRefresh ? null : await readCachedModels();

  if (cached && isFresh(cached) && !options?.forceRefresh) {
    return cached.models;
  }

  if (cached && allowStale && !options?.forceRefresh) {
    void refreshModelsInBackground();
    return cached.models;
  }

  const lock = await acquireRequestDeduplicationLock({
    scope: "openrouter-models-refresh",
    ttlMs: FETCH_LOCK_TTL_MS,
  });

  if (!lock.acquired) {
    const retryAfterMs = (lock.retryAfterSeconds ?? 1) * 1000;
    await new Promise((resolve) => setTimeout(resolve, Math.min(retryAfterMs, 1000)));
    const secondRead = await readCachedModels();
    if (secondRead) {
      return secondRead.models;
    }
  }

  try {
    const payload = await fetchModelsFromApi();
    await writeCachedModels(payload);
    return payload.models;
  } catch (error) {
    if (cached && allowStale) {
      logger.warn("Serving stale OpenRouter model cache after refresh failure", {
        error: error instanceof Error ? error.message : "Unknown error",
      });
      return cached.models;
    }

    throw error;
  } finally {
    if (lock.acquired) {
      await releaseRequestDeduplicationLock({
        key: lock.key,
        token: lock.token,
      });
    }
  }
}

export async function getOpenRouterModelPricing(modelName: string) {
  const models = await getOpenRouterModels();
  const model = models.find((entry: OpenRouterModel) => entry.id === modelName);

  if (!model || !model.promptPrice || !model.completionPrice) {
    return null;
  }

  const promptPricePerToken = Number(model.promptPrice);
  const completionPricePerToken = Number(model.completionPrice);

  if (!Number.isFinite(promptPricePerToken) || !Number.isFinite(completionPricePerToken)) {
    return null;
  }

  const cacheRead = model.cacheReadPrice != null ? Number(model.cacheReadPrice) : null;
  const cacheWrite = model.cacheWritePrice != null ? Number(model.cacheWritePrice) : null;

  return {
    promptPricePerToken,
    completionPricePerToken,
    cacheReadPricePerToken:
      cacheRead != null && Number.isFinite(cacheRead) && cacheRead > 0 ? cacheRead : null,
    cacheWritePricePerToken:
      cacheWrite != null && Number.isFinite(cacheWrite) && cacheWrite > 0 ? cacheWrite : null,
  };
}

export async function isKnownOpenRouterModel(modelName: string) {
  const models = await getOpenRouterModels();
  return models.some((model: OpenRouterModel) => model.id === modelName);
}
