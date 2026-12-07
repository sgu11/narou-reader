import { describe, expect, it } from "vitest";
import {
  isNativeDeepSeekModelName,
  mergeTranslationModelCatalog,
  NATIVE_DEEPSEEK_MODELS,
} from "@/modules/translation/infra/model-catalog";

describe("translation model catalog", () => {
  it("recognizes the official native DeepSeek V4 model slugs", () => {
    expect(isNativeDeepSeekModelName("deepseek/deepseek-v4-flash")).toBe(true);
    expect(isNativeDeepSeekModelName("deepseek/deepseek-v4-pro")).toBe(true);
    expect(isNativeDeepSeekModelName("deepseek/deepseek-chat")).toBe(false);
  });

  it("always puts native DeepSeek models in the picker catalog", () => {
    const catalog = mergeTranslationModelCatalog([]);

    expect(catalog.map((model) => model.id)).toEqual(
      NATIVE_DEEPSEEK_MODELS.map((model) => model.id),
    );
  });

  it("deduplicates OpenRouter rows when they share native DeepSeek ids", () => {
    const catalog = mergeTranslationModelCatalog([
      {
        id: "deepseek/deepseek-v4-flash",
        name: "DeepSeek: DeepSeek V4 Flash",
        contextLength: 1_000_000,
        promptPrice: "0.00000014",
        completionPrice: "0.00000028",
      },
      {
        id: "anthropic/claude-haiku",
        name: "Claude Haiku",
        contextLength: 200_000,
        promptPrice: "0.0000008",
        completionPrice: "0.000004",
      },
    ]);

    expect(catalog.filter((model) => model.id === "deepseek/deepseek-v4-flash")).toHaveLength(1);
    expect(catalog.find((model) => model.id === "deepseek/deepseek-v4-flash")?.name).toBe(
      "DeepSeek V4 Flash (native)",
    );
    expect(catalog.some((model) => model.id === "anthropic/claude-haiku")).toBe(true);
  });
});
