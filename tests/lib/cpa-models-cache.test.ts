import { describe, expect, it } from "vitest";
import {
  isCpaTextModelId,
  normalizeCpaModel,
} from "@/lib/cpa/models-cache";

describe("CPA models catalog", () => {
  it("keeps text aliases and excludes media aliases", () => {
    expect(isCpaTextModelId("gpt-5.6-sol")).toBe(true);
    expect(isCpaTextModelId("grok-imagine-image")).toBe(false);
    expect(isCpaTextModelId("grok-imagine-video")).toBe(false);
  });

  it("does not invent pricing or context metadata", () => {
    expect(normalizeCpaModel({ id: "kimi-k3", owned_by: "cpa" })).toEqual({
      id: "kimi-k3",
      name: "kimi-k3",
      owner: "cpa",
      contextLength: null,
      promptPrice: null,
      completionPrice: null,
    });
  });
});
