import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getOpenRouterModels: vi.fn(),
  warn: vi.fn(),
}));

vi.mock("@/lib/env", () => ({
  env: { OPENROUTER_API_KEY: "test-key" },
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: mocks.warn },
}));

vi.mock("@/lib/openrouter/models-cache", () => ({
  getOpenRouterModels: mocks.getOpenRouterModels,
}));

import {
  assertOpenRouterReasoningProfileCompatible,
  OpenRouterReasoningCapabilityError,
  validateOpenRouterReasoningProfile,
} from "@/modules/translation/infra/model-catalog";

const mandatoryModel = {
  id: "vendor/mandatory-reasoner",
  reasoning: {
    supportedEfforts: ["low", "high", "xhigh"],
    mandatory: true,
  },
};

describe("OpenRouter reasoning capability validation", () => {
  it("rejects a frozen/off profile before it can request effort none from a mandatory model", () => {
    expect(() => assertOpenRouterReasoningProfileCompatible({
      modelName: mandatoryModel.id,
      reasoning: "off",
      workload: "translate",
    }, mandatoryModel)).toThrow(OpenRouterReasoningCapabilityError);

    expect(() => assertOpenRouterReasoningProfileCompatible({
      modelName: mandatoryModel.id,
      reasoning: "off",
      workload: "translate",
    }, mandatoryModel)).toThrow(/requires reasoning/);
  });

  it("rejects any configured effort absent from supported_efforts", () => {
    expect(() => assertOpenRouterReasoningProfileCompatible({
      modelName: "vendor/low-only",
      reasoning: "high",
      workload: "summary",
    }, {
      id: "vendor/low-only",
      reasoning: { supportedEfforts: ["low"], mandatory: false },
    })).toThrow(/does not support reasoning effort "high"/);
  });

  it("looks up cached metadata and fails clearly for an incompatible workload", async () => {
    mocks.getOpenRouterModels.mockResolvedValue([mandatoryModel]);

    await expect(validateOpenRouterReasoningProfile({
      modelName: mandatoryModel.id,
      reasoning: "off",
      workload: "title",
    })).rejects.toThrow(/title workload is configured with reasoning "off"/);
  });

  it("reports unavailable catalog data without changing the configured policy", async () => {
    mocks.getOpenRouterModels.mockRejectedValue(new Error("catalog unavailable"));

    await expect(validateOpenRouterReasoningProfile({
      modelName: "vendor/unknown",
      reasoning: "off",
      workload: "summary",
    })).resolves.toEqual({ status: "catalog-unavailable" });
    expect(mocks.warn).toHaveBeenCalledWith(
      "OpenRouter reasoning capability validation unavailable",
      expect.objectContaining({ modelName: "vendor/unknown", workload: "summary" }),
    );
  });
});
