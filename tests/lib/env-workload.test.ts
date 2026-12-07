import { describe, expect, it } from "vitest";
import {
  buildOpenRouterRoutingBody,
  buildOpenRouterRoutingBodyForPolicy,
  resolveRuntimeWorkloadProfile,
} from "@/lib/env";

describe("OpenRouter reasoning routing", () => {
  it("requests a real off state instead of merely hiding reasoning tokens", () => {
    expect(
      buildOpenRouterRoutingBody("translate", "deepseek/deepseek-v4-flash"),
    ).toMatchObject({
      reasoning: { effort: "none", exclude: true },
    });
  });

  it("keeps non-off workload effort explicit", () => {
    expect(
      buildOpenRouterRoutingBody("compare", "openai/gpt-5.2"),
    ).toMatchObject({
      reasoning: { effort: "high" },
    });
  });

  it("uses a frozen routing policy without consulting the current workload", () => {
    expect(
      buildOpenRouterRoutingBodyForPolicy({
        reasoning: "high",
        providerHint: { only: ["PinnedProvider"] },
      }),
    ).toEqual({
      provider: { only: ["PinnedProvider"] },
      reasoning: { effort: "high" },
    });
  });
});

describe("runtime workload profile", () => {
  it("uses a persisted workload model override when reporting the effective route", () => {
    const profile = resolveRuntimeWorkloadProfile(
      "translate",
      "openai/gpt-5.2-mini",
    );

    expect(profile.modelName).toBe("openai/gpt-5.2-mini");
    expect(profile.expectedProvider).toBe("openrouter");
  });

  it("records known CPA provider-effective reasoning without guessing unknown aliases", () => {
    const kimi = resolveRuntimeWorkloadProfile("extraction", "kimi-k3", "cpa");
    const unknown = resolveRuntimeWorkloadProfile("extraction", "gpt-5.6-sol", "cpa");

    expect(kimi.expectedProvider).toBe("cpa");
    expect(kimi.providerEffectiveReasoning).toBe("low");
    expect(unknown.providerEffectiveReasoning).toBeNull();
  });
});
