import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const pubsubMocks = vi.hoisted(() => ({
  novelEventChannel: vi.fn((id: string) => `test:${id}`),
  subscribeToChannel: vi.fn(),
}));

vi.mock("@/lib/redis/client", () => ({
  isRedisConfigured: () => true,
}));

vi.mock("@/lib/redis/pubsub", () => ({
  novelEventChannel: pubsubMocks.novelEventChannel,
  subscribeToChannel: pubsubMocks.subscribeToChannel,
}));

import { GET } from "@/app/api/novels/[novelId]/events/route";

const NOVEL_ID = "00000000-0000-0000-0000-000000000001";
const CTX = { params: Promise.resolve({ novelId: NOVEL_ID }) };

function makeRequest(signal: AbortSignal) {
  return new NextRequest(
    `http://localhost/api/novels/${NOVEL_ID}/events`,
    { signal },
  );
}

async function flushMicrotasks(times = 5) {
  for (let i = 0; i < times; i++) {
    await Promise.resolve();
  }
}

describe("GET /api/novels/[novelId]/events", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    pubsubMocks.novelEventChannel.mockClear();
    pubsubMocks.subscribeToChannel.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("A: happy path emits heartbeat frames", async () => {
    const unsubscribe = vi.fn(async () => {});
    pubsubMocks.subscribeToChannel.mockResolvedValue(unsubscribe);

    const ac = new AbortController();
    const response = await GET(makeRequest(ac.signal), CTX);

    expect(response.headers.get("content-type")).toBe(
      "text/event-stream; charset=utf-8",
    );

    const reader = response.body!.getReader();
    const readPromise = reader.read();
    await vi.advanceTimersByTimeAsync(15_000);
    const { value, done } = await readPromise;

    expect(done).toBe(false);
    const text = new TextDecoder().decode(value);
    expect(text).toContain("event: heartbeat");
    expect(text).toContain("data:");

    ac.abort();
    await flushMicrotasks();
    reader.releaseLock();
  });

  it("B: enqueue failure triggers cleanup (Bug 1 regression)", async () => {
    const unsubscribe = vi.fn(async () => {});
    pubsubMocks.subscribeToChannel.mockResolvedValue(unsubscribe);

    const ac = new AbortController();
    const response = await GET(makeRequest(ac.signal), CTX);
    const reader = response.body!.getReader();

    await reader.cancel();
    await flushMicrotasks();

    await vi.advanceTimersByTimeAsync(15_000);
    await flushMicrotasks();

    expect(vi.getTimerCount()).toBe(0);
    expect(unsubscribe).toHaveBeenCalledTimes(1);

    ac.abort();
    await flushMicrotasks();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("C: mid-await abort releases subscriber without heartbeat (Bug 2 regression)", async () => {
    let resolveSub!: (u: () => Promise<void>) => void;
    const subPromise = new Promise<() => Promise<void>>((res) => {
      resolveSub = res;
    });
    pubsubMocks.subscribeToChannel.mockReturnValue(subPromise);

    const ac = new AbortController();
    const responsePromise = GET(makeRequest(ac.signal), CTX);

    await flushMicrotasks();
    ac.abort();
    await flushMicrotasks();

    const unsubscribe = vi.fn(async () => {});
    resolveSub(unsubscribe);
    await flushMicrotasks(10);

    const response = await responsePromise;
    await flushMicrotasks(10);

    expect(vi.getTimerCount()).toBe(0);
    expect(unsubscribe).toHaveBeenCalledTimes(1);

    response.body?.cancel().catch(() => {});
  });

  it("D: already-aborted signal skips subscribe and starts no timers", async () => {
    const unsubscribe = vi.fn(async () => {});
    pubsubMocks.subscribeToChannel.mockResolvedValue(unsubscribe);

    const ac = new AbortController();
    ac.abort();

    const response = await GET(makeRequest(ac.signal), CTX);
    await flushMicrotasks(10);

    expect(vi.getTimerCount()).toBe(0);
    expect(pubsubMocks.subscribeToChannel).not.toHaveBeenCalled();

    const reader = response.body!.getReader();
    const result = await reader.read();
    expect(result.done).toBe(true);
  });

  it("E: double-abort unsubscribes exactly once", async () => {
    const unsubscribe = vi.fn(async () => {});
    pubsubMocks.subscribeToChannel.mockResolvedValue(unsubscribe);

    const ac = new AbortController();
    const response = await GET(makeRequest(ac.signal), CTX);
    await flushMicrotasks();

    ac.abort();
    ac.abort();
    await flushMicrotasks(10);

    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);

    response.body?.cancel().catch(() => {});
  });

  it("F: subscription failure emits error event and cleans up", async () => {
    pubsubMocks.subscribeToChannel.mockRejectedValue(new Error("boom"));

    const ac = new AbortController();
    const response = await GET(makeRequest(ac.signal), CTX);
    const reader = response.body!.getReader();

    const first = await reader.read();
    expect(first.done).toBe(false);
    const text = new TextDecoder().decode(first.value);
    expect(text).toContain("event: error");
    expect(text).toContain("subscription-failed");

    expect(vi.getTimerCount()).toBe(0);

    const second = await reader.read();
    expect(second.done).toBe(true);

    ac.abort();
    await flushMicrotasks();
  });
});
