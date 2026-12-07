import { describe, it, expect, vi } from "vitest";
import {
  createAdaptivePacer,
  fetchWithRetry,
  isRateLimitError,
  isRetryableFetchError,
  retryDelayMs,
} from "@/modules/catalog/application/fetch-retry";

describe("isRetryableFetchError", () => {
  it("classifies throttling and outage statuses as retryable", () => {
    expect(isRetryableFetchError(new Error("Failed to fetch x: HTTP 429"))).toBe(true);
    expect(isRetryableFetchError(new Error("alphapolis: GET url returned 503"))).toBe(true);
    expect(isRetryableFetchError(new Error("kakuyomu fetch url failed: HTTP 504"))).toBe(true);
  });

  it("classifies timeouts and connection resets as retryable", () => {
    expect(isRetryableFetchError(new Error("The operation timed out"))).toBe(true);
    expect(isRetryableFetchError(new Error("fetch failed: ECONNRESET"))).toBe(true);
  });

  it("does not retry permanent failures", () => {
    expect(isRetryableFetchError(new Error("Failed to fetch x: HTTP 404"))).toBe(false);
    expect(isRetryableFetchError(new Error("alphapolis: CSRF token not found in episode page"))).toBe(false);
  });
});

describe("isRateLimitError", () => {
  it("identifies 429s", () => {
    expect(isRateLimitError(new Error("HTTP 429"))).toBe(true);
    expect(isRateLimitError(new Error("HTTP 503"))).toBe(false);
  });
});

describe("retryDelayMs", () => {
  it("grows exponentially with attempts", () => {
    const noJitter = () => 0;
    expect(retryDelayMs(0, false, noJitter)).toBe(2_000);
    expect(retryDelayMs(1, false, noJitter)).toBe(4_000);
    expect(retryDelayMs(2, false, noJitter)).toBe(8_000);
  });

  it("uses a much longer base for rate limits", () => {
    const noJitter = () => 0;
    expect(retryDelayMs(0, true, noJitter)).toBe(10_000);
    expect(retryDelayMs(1, true, noJitter)).toBe(20_000);
  });
});

describe("fetchWithRetry", () => {
  it("retries retryable failures and returns the eventual success", async () => {
    let calls = 0;
    const fn = vi.fn(async () => {
      calls++;
      if (calls < 3) throw new Error("HTTP 503");
      return "ok";
    });
    const result = await fetchWithRetry(fn, { sleep: async () => {} });
    expect(result).toBe("ok");
    expect(calls).toBe(3);
  });

  it("throws immediately on permanent failures", async () => {
    const fn = vi.fn(async () => {
      throw new Error("HTTP 404");
    });
    await expect(fetchWithRetry(fn, { sleep: async () => {} })).rejects.toThrow("404");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("gives up after the retry budget", async () => {
    const fn = vi.fn(async () => {
      throw new Error("HTTP 429");
    });
    await expect(fetchWithRetry(fn, { sleep: async () => {} })).rejects.toThrow("429");
    expect(fn).toHaveBeenCalledTimes(4);
  });
});

describe("createAdaptivePacer", () => {
  it("doubles the inter-fetch delay after rate-limit events, capped", () => {
    const pacer = createAdaptivePacer(1_000);
    expect(pacer.currentDelayMs()).toBe(1_000);
    pacer.onRateLimited();
    expect(pacer.currentDelayMs()).toBe(2_000);
    pacer.onRateLimited();
    pacer.onRateLimited();
    pacer.onRateLimited();
    expect(pacer.currentDelayMs()).toBe(8_000);
  });

  it("steps back down after a sustained run of successes", () => {
    const pacer = createAdaptivePacer(1_000);
    pacer.onRateLimited();
    expect(pacer.currentDelayMs()).toBe(2_000);
    for (let i = 0; i < 10; i++) pacer.onSuccess();
    expect(pacer.currentDelayMs()).toBe(1_000);
  });
});
