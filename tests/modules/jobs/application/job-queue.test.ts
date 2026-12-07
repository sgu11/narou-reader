import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("getJobQueue without Redis", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv("REDIS_URL", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("uses the inline queue, preserving title follow-up execution in dev", async () => {
    const { getJobQueue } = await import("@/modules/jobs/application/job-queue");
    const { InlineJobQueue } = await import("@/modules/jobs/infra/inline-job-queue");

    const first = getJobQueue();
    const second = getJobQueue();

    expect(first).toBe(second);
    expect(first).toBeInstanceOf(InlineJobQueue);
  });
});
