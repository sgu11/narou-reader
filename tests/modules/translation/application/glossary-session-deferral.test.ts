import { describe, expect, it } from "vitest";
import {
  GlossarySessionActiveError,
  GLOSSARY_SESSION_UNCLAIMED_RECHECK_MS,
  getGlossarySessionDeferralDelay,
} from "@/modules/translation/application/glossary-session-guard";

describe("glossary session deferral", () => {
  const now = new Date("2026-07-30T00:00:00.000Z");

  it("waits through a live session lease instead of completing extraction as 0/0", () => {
    expect(
      getGlossarySessionDeferralDelay(
        new Date("2026-07-30T00:02:00.000Z"),
        now,
      ),
    ).toBe(120_100);
  });

  it("uses a bounded wake-up for an active session that is waiting to be claimed", () => {
    expect(getGlossarySessionDeferralDelay(null, now)).toBe(
      GLOSSARY_SESSION_UNCLAIMED_RECHECK_MS,
    );
    expect(GLOSSARY_SESSION_UNCLAIMED_RECHECK_MS).toBe(30_000);
  });

  it("does not churn every second while recovery owns an expired session", () => {
    expect(
      getGlossarySessionDeferralDelay(
        new Date("2026-07-29T23:59:59.000Z"),
        now,
      ),
    ).toBe(GLOSSARY_SESSION_UNCLAIMED_RECHECK_MS);
  });

  it("preserves the owning session and delay in the defer signal", () => {
    const error = new GlossarySessionActiveError("session-1", 4_000);
    expect(error.name).toBe("GlossarySessionActiveError");
    expect(error.sessionId).toBe("session-1");
    expect(error.delayMs).toBe(4_000);
  });
});
