import { describe, expect, it } from "vitest";
import {
  canClaimTranslationForProcessing,
} from "@/modules/translation/application/request-translation";
describe("cancelled-translation retry policy", () => {
  it("keeps cancelled rows out of the automatic job-retry reclaim path", () => {
    expect(canClaimTranslationForProcessing("failed", "CANCELLED")).toBe(false);
    expect(canClaimTranslationForProcessing("failed", "SESSION_ABORTED")).toBe(false);
    expect(canClaimTranslationForProcessing("failed", "TRANSLATION_ERROR")).toBe(true);
    expect(canClaimTranslationForProcessing("failed", "STALE_RECOVERY")).toBe(true);
  });
});
