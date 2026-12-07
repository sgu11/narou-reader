import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("OPENROUTER_MAX_TOKENS_TRANSLATE", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv("OPENROUTER_MAX_TOKENS_TRANSLATE", "8192");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("feeds the translate workload profile", async () => {
    const { resolveWorkloadProfile } = await import("@/lib/env");

    expect(resolveWorkloadProfile("translate").maxTokens).toBe(8192);
  });
});
