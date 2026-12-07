import { describe, expect, it } from "vitest";
import {
  DEFAULT_TRANSLATION_PROVIDER_PREFERENCE,
  isTranslationProviderPreference,
  resolveProviderScopedWorkloadModel,
  TRANSLATION_PROVIDER_PREFERENCES,
} from "@/modules/translation/domain/provider-routing";

describe("translation provider routing preference", () => {
  it("keeps the persisted preference values in UI order", () => {
    expect(TRANSLATION_PROVIDER_PREFERENCES).toEqual([
      "auto",
      "deepseek-native",
      "openrouter",
      "cpa",
      "opencode-go",
    ]);
    expect(DEFAULT_TRANSLATION_PROVIDER_PREFERENCE).toBe("auto");
  });

  it("guards unknown or non-string values", () => {
    expect(isTranslationProviderPreference("auto")).toBe(true);
    expect(isTranslationProviderPreference("cpa")).toBe(true);
    expect(isTranslationProviderPreference("native")).toBe(false);
    expect(isTranslationProviderPreference(null)).toBe(false);
  });

  it("uses the saved base model for explicit providers and host defaults for auto", () => {
    expect(resolveProviderScopedWorkloadModel({
      providerPreference: "cpa",
      baseModelName: "gpt-5.6-sol",
      autoModelName: "deepseek/deepseek-v4-flash",
    })).toBe("gpt-5.6-sol");
    expect(resolveProviderScopedWorkloadModel({
      providerPreference: "auto",
      baseModelName: "gpt-5.6-sol",
      autoModelName: "deepseek/deepseek-v4-flash",
    })).toBe("deepseek/deepseek-v4-flash");
    expect(resolveProviderScopedWorkloadModel({
      providerPreference: "cpa",
      baseModelName: "gpt-5.6-sol",
      autoModelName: "deepseek/deepseek-v4-flash",
      workloadModelOverride: "kimi-k3",
    })).toBe("kimi-k3");
  });
});
