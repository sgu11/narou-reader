import { describe, it, expect } from "vitest";
import { __getRetryDelayMsForTest as getRetryDelayMs } from "@/modules/jobs/application/job-runtime";
import {
  canRecoverObservedExpiredJob,
  canRenewObservedJobLease,
  isJobLeaseExpired,
  JOB_LEASE_MS,
  shouldAutoRecoverExpiredJob,
} from "@/modules/jobs/application/job-runs";
import { TRANSLATION_LEASE_MS } from "@/modules/translation/application/request-translation";
import { SESSION_LEASE_MS } from "@/modules/translation/application/translation-session-safety";

describe("getRetryDelayMs", () => {
  it("returns 1s on first attempt (attemptCount=1)", () => {
    expect(getRetryDelayMs(1)).toBe(1_000);
  });

  it("doubles on each attempt: 2s, 4s, 8s, 16s, 32s", () => {
    expect(getRetryDelayMs(2)).toBe(2_000);
    expect(getRetryDelayMs(3)).toBe(4_000);
    expect(getRetryDelayMs(4)).toBe(8_000);
    expect(getRetryDelayMs(5)).toBe(16_000);
    expect(getRetryDelayMs(6)).toBe(32_000);
  });

  it("caps at 60s for high attempt counts", () => {
    expect(getRetryDelayMs(7)).toBe(60_000);
    expect(getRetryDelayMs(20)).toBe(60_000);
    expect(getRetryDelayMs(1000)).toBe(60_000);
  });

  it("treats attemptCount<=0 as first attempt (1s, no negative exponent)", () => {
    expect(getRetryDelayMs(0)).toBe(1_000);
    expect(getRetryDelayMs(-5)).toBe(1_000);
  });
});

describe("persisted job leases", () => {
  const now = new Date("2026-07-30T00:00:00.000Z");

  it("recovers an expired lease but not a live worker", () => {
    expect(isJobLeaseExpired(new Date("2026-07-29T23:59:59.999Z"), now)).toBe(true);
    expect(isJobLeaseExpired(new Date("2026-07-30T00:00:00.001Z"), now)).toBe(false);
  });

  it("does not auto-recover legacy running rows with no lease", () => {
    expect(isJobLeaseExpired(null, now)).toBe(false);
  });

  it("only auto-recovers handlers fenced by a domain lease", () => {
    expect(shouldAutoRecoverExpiredJob("translation.episode")).toBe(true);
    expect(shouldAutoRecoverExpiredJob("translation.session-advance")).toBe(true);
    expect(shouldAutoRecoverExpiredJob("translation.session-summary")).toBe(true);
    expect(shouldAutoRecoverExpiredJob("glossary.extract")).toBe(false);
    expect(shouldAutoRecoverExpiredJob("glossary.generate")).toBe(false);
    expect(shouldAutoRecoverExpiredJob("catalog.ingest-all")).toBe(false);
  });

  it("lets a heartbeat renewal win the reaper select-to-CAS race", () => {
    expect(
      canRecoverObservedExpiredJob({
        observedLeaseToken: "lease-a",
        currentLeaseToken: "lease-a",
        currentLeaseExpiresAt: new Date("2026-07-30T00:01:00.000Z"),
        now,
      }),
    ).toBe(false);
    expect(
      canRecoverObservedExpiredJob({
        observedLeaseToken: "lease-a",
        currentLeaseToken: "lease-b",
        currentLeaseExpiresAt: new Date("2026-07-29T23:59:00.000Z"),
        now,
      }),
    ).toBe(false);
  });

  it("renews an observed near-expiry lease atomically before an effect, then rejects stale revocation", () => {
    const nearExpiry = new Date("2026-07-30T00:00:00.001Z");
    expect(
      canRenewObservedJobLease({
        currentStatus: "running",
        observedLeaseToken: "lease-a",
        currentLeaseToken: "lease-a",
        currentLeaseExpiresAt: nearExpiry,
        now,
      }),
    ).toBe(true);

    expect(
      canRecoverObservedExpiredJob({
        observedLeaseToken: "lease-a",
        currentLeaseToken: "lease-a",
        currentLeaseExpiresAt: new Date(
          now.getTime() + JOB_LEASE_MS,
        ),
        now,
      }),
    ).toBe(false);

    expect(
      canRenewObservedJobLease({
        currentStatus: "failed",
        observedLeaseToken: "lease-a",
        currentLeaseToken: null,
        currentLeaseExpiresAt: null,
        now,
      }),
    ).toBe(false);
  });

  it("keeps the job lease longer than every translation domain lease", () => {
    expect(JOB_LEASE_MS).toBeGreaterThan(TRANSLATION_LEASE_MS);
    expect(JOB_LEASE_MS).toBeGreaterThan(SESSION_LEASE_MS);
  });
});
