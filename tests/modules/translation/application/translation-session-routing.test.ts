import { describe, expect, it } from "vitest";
import {
  chooseSessionConflictAction,
  resolveSessionModelName,
} from "@/modules/translation/application/translation-sessions";

describe("resolveSessionModelName", () => {
  it("uses explicit model overrides before workload overrides", () => {
    expect(
      resolveSessionModelName({
        explicitModelName: "deepseek/deepseek-v4-pro",
        settingsModelName: "google/gemini-2.5-flash-lite",
        workloadOverrides: { translate: "deepseek/deepseek-v4-flash" },
        envDefaultModelName: "fallback-model",
      }),
    ).toBe("deepseek/deepseek-v4-pro");
  });

  it("uses translate workload override before the general settings model", () => {
    expect(
      resolveSessionModelName({
        settingsModelName: "google/gemini-2.5-flash-lite",
        workloadOverrides: { translate: "deepseek/deepseek-v4-flash" },
        envDefaultModelName: "fallback-model",
      }),
    ).toBe("deepseek/deepseek-v4-flash");
  });
});

describe("chooseSessionConflictAction", () => {
  it("processes an existing queued row instead of advancing past it", () => {
    expect(chooseSessionConflictAction({ status: "queued" })).toBe("process");
  });

  it("processes an existing failed row so retries can reuse the same identity", () => {
    expect(chooseSessionConflictAction({ status: "failed" })).toBe("process");
  });

  it("advances only when the existing row is already available", () => {
    expect(chooseSessionConflictAction({ status: "available" })).toBe("advance");
  });
});
