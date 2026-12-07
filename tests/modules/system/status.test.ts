import { describe, expect, it } from "vitest";
import { resolveServedRevision } from "@/modules/system/application/status";
import { formatJobStatus } from "@/modules/system/domain/status";

describe("system status", () => {
  it("formats active job counts for the masthead", () => {
    expect(
      formatJobStatus({
        running: 2,
        queued: 3,
        failedRecent: 1,
        lastActivityAt: null,
        oldestQueuedAt: null,
      }),
    ).toEqual({
      label: "jobs 2 running · 3 queued · 1 failed 24h",
      tone: "danger",
    });
  });

  it("formats idle when no jobs need attention", () => {
    expect(
      formatJobStatus({
        running: 0,
        queued: 0,
        failedRecent: 0,
        lastActivityAt: null,
        oldestQueuedAt: null,
      }),
    ).toEqual({
      label: "jobs idle",
      tone: "idle",
    });
  });

  it("normalizes the served revision to a short git hash", () => {
    expect(
      resolveServedRevision({
        APP_REVISION: "2cab549a6c96c6ef8a0a6dc2ddf701ff8565cd1e",
      }),
    ).toBe("2cab549");
  });

  it("falls back to dev when no revision is provided", () => {
    expect(resolveServedRevision({})).toBe("dev");
  });

  it("prefers a generated revision file over the default Docker dev arg", () => {
    expect(resolveServedRevision({ APP_REVISION: "dev" }, "2cab549")).toBe("2cab549");
  });
});
