import { describe, expect, it } from "vitest";
import {
  MAX_INITIAL_EPISODE_OUTPUT_TOKENS,
  resolveEpisodeOutputTokenBudget,
} from "@/modules/translation/infra/episode-output-budget";

describe("resolveEpisodeOutputTokenBudget", () => {
  it("uses a configured translate max-token value as an initial budget floor", () => {
    expect(resolveEpisodeOutputTokenBudget(100, 8192)).toBe(8192);
  });

  it("never lets a small configuration undercut the adaptive long-episode estimate", () => {
    const longEpisodeBudget = resolveEpisodeOutputTokenBudget(12_000, 1024);

    expect(longEpisodeBudget).toBeGreaterThan(1024);
    expect(longEpisodeBudget).toBe(
      Math.ceil((12_000 * 1.5) / 1.2) + 2048,
    );
  });

  it("caps only the initial request budget at the existing safe ceiling", () => {
    expect(resolveEpisodeOutputTokenBudget(1_000_000, 200_000)).toBe(
      MAX_INITIAL_EPISODE_OUTPUT_TOKENS,
    );
  });
});
