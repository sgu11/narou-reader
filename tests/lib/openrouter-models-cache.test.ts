import { describe, expect, it } from "vitest";
import { normalizeOpenRouterModel } from "@/lib/openrouter/models-cache";

describe("OpenRouter model cache normalization", () => {
  it("retains documented reasoning capabilities from /models", () => {
    expect(normalizeOpenRouterModel({
      id: "vendor/mandatory-reasoner",
      name: "Mandatory Reasoner",
      context_length: 128_000,
      pricing: { prompt: "0.000001", completion: "0.000004" },
      reasoning: {
        supported_efforts: ["low", "high", "xhigh"],
        mandatory: true,
      },
    })).toMatchObject({
      id: "vendor/mandatory-reasoner",
      reasoning: {
        supportedEfforts: ["low", "high", "xhigh"],
        mandatory: true,
      },
    });
  });

  it("keeps missing reasoning metadata unknown instead of inventing support", () => {
    expect(normalizeOpenRouterModel({ id: "vendor/unknown" })).toEqual({
      id: "vendor/unknown",
      name: "vendor/unknown",
      contextLength: null,
      promptPrice: null,
      completionPrice: null,
      cacheReadPrice: null,
      cacheWritePrice: null,
    });
  });
});
