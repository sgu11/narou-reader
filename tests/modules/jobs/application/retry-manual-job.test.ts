import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getJobRun: vi.fn(),
  getJobQueue: vi.fn(),
  enqueue: vi.fn(),
}));

vi.mock("@/modules/jobs/application/job-runs", () => ({
  getJobRun: mocks.getJobRun,
}));

vi.mock("@/modules/jobs/application/job-queue", () => ({
  getJobQueue: mocks.getJobQueue,
}));

import {
  isManualRetryRequiredResult,
  manualRetryDedupeKey,
  retryManualJob,
} from "@/modules/jobs/application/retry-manual-job";

const SOURCE_JOB = {
  id: "00000000-0000-0000-0000-000000000001",
  jobType: "glossary.extract",
  entityType: "episode",
  entityId: "00000000-0000-0000-0000-000000000002",
  status: "failed",
  attemptCount: 1,
  payloadJson: {
    novelId: "00000000-0000-0000-0000-000000000003",
    episodeId: "00000000-0000-0000-0000-000000000002",
    episodeNumber: 7,
    translationId: "00000000-0000-0000-0000-000000000004",
  },
  resultJson: {
    errorMessage: "Expired job lease requires manual retry",
    recovery: "manual-retry-required",
  },
  dedupeKey: null,
  scheduledAt: null,
  leaseToken: null,
  leaseExpiresAt: null,
  startedAt: new Date("2026-07-30T00:00:00.000Z"),
  completedAt: new Date("2026-07-30T00:20:00.000Z"),
  createdAt: new Date("2026-07-29T23:59:00.000Z"),
  updatedAt: new Date("2026-07-30T00:20:00.000Z"),
};

describe("manual unsafe-job retry", () => {
  beforeEach(() => {
    mocks.getJobRun.mockReset();
    mocks.getJobQueue.mockReset();
    mocks.enqueue.mockReset();
    mocks.getJobQueue.mockReturnValue({ enqueue: mocks.enqueue });
  });

  it("requires the exact manual-retry recovery marker", () => {
    expect(isManualRetryRequiredResult({ recovery: "manual-retry-required" })).toBe(true);
    expect(isManualRetryRequiredResult({ recovery: "manual-retry-required " })).toBe(false);
    expect(isManualRetryRequiredResult({ recovery: ["manual-retry-required"] })).toBe(false);
    expect(isManualRetryRequiredResult(null)).toBe(false);
  });

  it("creates a new active retry using the original payload and entity", async () => {
    const source = structuredClone(SOURCE_JOB);
    mocks.getJobRun.mockResolvedValue(source);
    mocks.enqueue.mockResolvedValue({ id: "00000000-0000-0000-0000-000000000099" });

    const outcome = await retryManualJob(source.id);

    expect(outcome).toEqual({
      kind: "queued",
      sourceJobId: source.id,
      retryJobId: "00000000-0000-0000-0000-000000000099",
      jobType: "glossary.extract",
    });
    expect(mocks.enqueue).toHaveBeenCalledWith(
      "glossary.extract",
      source.payloadJson,
      {
        entityType: source.entityType,
        entityId: source.entityId,
        dedupeKey: manualRetryDedupeKey(source.id),
      },
    );
    expect(source).toEqual(SOURCE_JOB);
  });

  it.each([
    [{ ...SOURCE_JOB, status: "running" }, "not_failed"],
    [{ ...SOURCE_JOB, resultJson: { recovery: "different" } }, "not_manual_retry"],
    [{ ...SOURCE_JOB, jobType: "unknown.handler" }, "unknown_job_type"],
  ])("fails closed for ineligible source jobs", async (source, reason) => {
    mocks.getJobRun.mockResolvedValue(source);

    await expect(retryManualJob(SOURCE_JOB.id)).resolves.toEqual({
      kind: "conflict",
      reason,
    });
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });

  it("reports a missing source without trying to enqueue", async () => {
    mocks.getJobRun.mockResolvedValue(null);

    await expect(retryManualJob(SOURCE_JOB.id)).resolves.toEqual({ kind: "not_found" });
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });
});
