import { beforeEach, describe, expect, it, vi } from "vitest";

const redisMocks = vi.hoisted(() => ({
  createRedisConnection: vi.fn(),
  getRedisClient: vi.fn(),
  isRedisConfigured: vi.fn(),
}));

vi.mock("@/lib/redis/client", () => ({
  createRedisConnection: redisMocks.createRedisConnection,
  getRedisClient: redisMocks.getRedisClient,
  isRedisConfigured: redisMocks.isRedisConfigured,
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

describe("subscribeToChannel", () => {
  let subscribeToChannel: typeof import("@/lib/redis/pubsub").subscribeToChannel;
  let sub: {
    subscribe: ReturnType<typeof vi.fn>;
    unsubscribe: ReturnType<typeof vi.fn>;
  };

  beforeEach(async () => {
    vi.resetModules();
    sub = {
      subscribe: vi.fn().mockResolvedValue(undefined),
      unsubscribe: vi.fn().mockResolvedValue(undefined),
    };
    redisMocks.createRedisConnection.mockReset();
    redisMocks.createRedisConnection.mockResolvedValue(sub);
    redisMocks.getRedisClient.mockReset();
    redisMocks.isRedisConfigured.mockReset();
    ({ subscribeToChannel } = await import("@/lib/redis/pubsub"));
  });

  it("subscribes once for sequential handlers and unsubscribes after the last release", async () => {
    const first = await subscribeToChannel("novel:1", vi.fn());
    const second = await subscribeToChannel("novel:1", vi.fn());

    expect(sub.subscribe).toHaveBeenCalledTimes(1);

    await first();
    expect(sub.unsubscribe).not.toHaveBeenCalled();
    await second();
    expect(sub.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("clears a failed subscription so the next caller retries", async () => {
    sub.subscribe
      .mockRejectedValueOnce(new Error("Redis unavailable"))
      .mockResolvedValueOnce(undefined);

    await expect(subscribeToChannel("novel:2", vi.fn())).rejects.toThrow("Redis unavailable");
    const release = await subscribeToChannel("novel:2", vi.fn());

    expect(sub.subscribe).toHaveBeenCalledTimes(2);
    await release();
  });

  it("waits for an in-flight unsubscribe before resubscribing", async () => {
    const first = await subscribeToChannel("novel:3", vi.fn());
    let resolveUnsubscribe!: () => void;
    sub.unsubscribe.mockImplementationOnce(
      () => new Promise<void>((resolve) => {
        resolveUnsubscribe = resolve;
      }),
    );

    const releasing = first();
    await Promise.resolve();
    const secondSubscription = subscribeToChannel("novel:3", vi.fn());

    expect(sub.subscribe).toHaveBeenCalledTimes(1);
    resolveUnsubscribe();
    const second = await secondSubscription;
    await releasing;

    expect(sub.subscribe).toHaveBeenCalledTimes(2);
    await second();
  });

  it("forces a fresh subscribe after an unsubscribe reply is lost", async () => {
    const first = await subscribeToChannel("novel:4", vi.fn());
    sub.unsubscribe.mockRejectedValueOnce(new Error("connection dropped after unsubscribe"));

    await first();
    const second = await subscribeToChannel("novel:4", vi.fn());

    expect(sub.subscribe).toHaveBeenCalledTimes(2);
    await second();
  });
});
