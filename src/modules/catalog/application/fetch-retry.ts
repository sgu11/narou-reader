import { logger } from "@/lib/logger";

export const MAX_FETCH_RETRIES = 3;

const RETRYABLE_STATUS = /\b(429|502|503|504)\b/;
const NETWORK_ERROR =
  /time[d]? ?out|ETIMEDOUT|ECONNRESET|ECONNREFUSED|fetch failed|aborted|socket hang up/i;

export function isRetryableFetchError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return RETRYABLE_STATUS.test(msg) || NETWORK_ERROR.test(msg);
}

export function isRateLimitError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /\b429\b/.test(msg) || /rate.?limit/i.test(msg);
}

export function retryDelayMs(
  attempt: number,
  rateLimited: boolean,
  random: () => number = Math.random,
): number {
  const base = rateLimited ? 10_000 : 2_000;
  return base * 2 ** attempt + Math.floor(random() * 1_000);
}

export async function fetchWithRetry<T>(
  fn: () => Promise<T>,
  opts?: {
    sleep?: (ms: number) => Promise<void>;
    label?: string;
  },
): Promise<T> {
  const sleep =
    opts?.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= MAX_FETCH_RETRIES || !isRetryableFetchError(err)) {
        throw err;
      }
      const delay = retryDelayMs(attempt, isRateLimitError(err));
      logger.warn("Source fetch failed; backing off", {
        label: opts?.label,
        attempt,
        delayMs: delay,
        error: err instanceof Error ? err.message : String(err),
      });
      await sleep(delay);
    }
  }
}

export function createAdaptivePacer(baseDelayMs: number) {
  const MAX_LEVEL = 3;
  const SUCCESSES_PER_STEP_DOWN = 10;
  let level = 0;
  let successStreak = 0;

  return {
    onRateLimited() {
      level = Math.min(level + 1, MAX_LEVEL);
      successStreak = 0;
    },
    onSuccess() {
      successStreak += 1;
      if (successStreak >= SUCCESSES_PER_STEP_DOWN && level > 0) {
        level -= 1;
        successStreak = 0;
      }
    },
    currentDelayMs() {
      return baseDelayMs * 2 ** level;
    },
  };
}
