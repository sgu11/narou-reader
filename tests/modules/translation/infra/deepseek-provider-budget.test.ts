import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  resolveDeepSeekNativeReasoningEffort: vi.fn(),
  resolveWorkloadProfile: vi.fn(),
}));

vi.mock("@/lib/env", () => ({
  env: { DEEPSEEK_API_URL: "https://deepseek.test" },
  resolveDeepSeekNativeReasoningEffort: mocks.resolveDeepSeekNativeReasoningEffort,
  resolveWorkloadProfile: mocks.resolveWorkloadProfile,
}));

vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/ops-metrics", () => ({
  extractUsageTelemetry: () => ({
    cacheHitTokens: null,
    cacheMissTokens: null,
    reasoningTokens: null,
  }),
  recordLlmProviderError: vi.fn(),
}));

import { DeepSeekProvider } from "@/modules/translation/infra/deepseek-provider";

function successfulResponse() {
  return new Response(JSON.stringify({
    model: "deepseek-v4",
    choices: [{ message: { content: "번역문" }, finish_reason: "stop" }],
    usage: {},
  }), { status: 200 });
}

describe("DeepSeekProvider episode output budget", () => {
  beforeEach(() => {
    mocks.resolveDeepSeekNativeReasoningEffort.mockReset();
    mocks.resolveWorkloadProfile.mockReset();
    mocks.resolveDeepSeekNativeReasoningEffort.mockImplementation((effort) => (
      effort === "off" ? "off" : "high"
    ));
    mocks.resolveWorkloadProfile.mockReturnValue({
      modelName: "deepseek/deepseek-v4",
      reasoning: "off",
      maxTokens: 8192,
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(successfulResponse()));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("uses the configured translate profile for the initial native request", async () => {
    const provider = new DeepSeekProvider(
      "test-key",
      "deepseek/deepseek-v4",
      undefined,
      undefined,
      "https://deepseek.test",
    );

    const result = await provider.translate({
      sourceText: "短い本文",
      sourceLanguage: "ja",
      targetLanguage: "ko",
    });

    const body = JSON.parse((vi.mocked(fetch).mock.calls[0][1] as RequestInit).body as string);
    expect(body.max_tokens).toBe(8192);
    expect(result.returnedModelName).toBe("deepseek-v4");
    expect(mocks.resolveWorkloadProfile).toHaveBeenCalledWith("translate");
  });

  it("uses frozen max-token and reasoning policy without an environment lookup", async () => {
    const provider = new DeepSeekProvider(
      "test-key",
      "deepseek/deepseek-v4",
      undefined,
      undefined,
      "https://deepseek.test",
      undefined,
      {
        reasoning: "high",
        maxTokens: 12_288,
        openRouterProviderHint: null,
      },
    );

    await provider.translate({
      sourceText: "短い本文",
      sourceLanguage: "ja",
      targetLanguage: "ko",
    });

    const body = JSON.parse((vi.mocked(fetch).mock.calls[0][1] as RequestInit).body as string);
    expect(body.max_tokens).toBe(12_288);
    expect(mocks.resolveWorkloadProfile).not.toHaveBeenCalled();
    expect(mocks.resolveDeepSeekNativeReasoningEffort).toHaveBeenCalledWith("high");
  });
});
