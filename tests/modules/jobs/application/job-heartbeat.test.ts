import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { __createHeartbeatForTest as createHeartbeat } from "@/modules/jobs/application/job-runtime";

describe("createHeartbeat", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("invokes the beat function on every interval while running", async () => {
    const beat = vi.fn().mockResolvedValue(undefined);
    const stop = createHeartbeat(beat, 60_000);

    expect(beat).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(beat).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(beat).toHaveBeenCalledTimes(3);

    stop();
  });

  it("stops invoking after stop() is called", async () => {
    const beat = vi.fn().mockResolvedValue(undefined);
    const stop = createHeartbeat(beat, 60_000);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(beat).toHaveBeenCalledTimes(1);

    stop();
    await vi.advanceTimersByTimeAsync(300_000);
    expect(beat).toHaveBeenCalledTimes(1);
  });

  it("keeps beating when the beat function rejects", async () => {
    const beat = vi.fn().mockRejectedValue(new Error("db unavailable"));
    const stop = createHeartbeat(beat, 60_000);

    await vi.advanceTimersByTimeAsync(180_000);
    expect(beat).toHaveBeenCalledTimes(3);

    stop();
  });
});
