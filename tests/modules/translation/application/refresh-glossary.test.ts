import { describe, expect, it } from "vitest";
import {
  isGlobalIncrementalGlossaryRefresh,
  resolveGlossaryRefreshCursorThrough,
  resolveGlossaryRefreshSampleSize,
  selectGlossaryRefreshSample,
} from "@/modules/translation/application/refresh-glossary";

describe("resolveGlossaryRefreshSampleSize", () => {
  it("keeps ad-hoc refreshes capped", () => {
    expect(resolveGlossaryRefreshSampleSize({ sampleSize: 100 })).toBe(20);
  });

  it("samples a long eligible session across its full canonical episode interval", () => {
    const rows = Array.from({ length: 100 }, (_, index) => ({
      episodeId: `episode-${index + 1}`,
      episodeNumber: index + 1,
      translationId: `translation-${index + 1}`,
      isCanonical: true,
      completedAt: new Date(`2026-07-${String((index % 28) + 1).padStart(2, "0")}T00:00:00.000Z`),
    }));

    const selected = selectGlossaryRefreshSample(rows, 10);
    const episodeNumbers = selected.map((row) => row.episodeNumber);
    expect(episodeNumbers).toContain(1);
    expect(episodeNumbers).toContain(31);
    expect(episodeNumbers).toContain(61);
    expect(episodeNumbers).toContain(100);
    expect(selected).toHaveLength(10);
  });

  it("uses the pre-sampling cursor boundary and never advances after a failed extraction", () => {
    const startedAt = new Date("2026-07-30T10:00:00.000Z");
    expect(resolveGlossaryRefreshCursorThrough({
      refreshStartedAt: startedAt,
      sampledCount: 2,
      hadExtractionFailure: false,
    })).toEqual(startedAt);
    expect(resolveGlossaryRefreshCursorThrough({
      refreshStartedAt: startedAt,
      sampledCount: 2,
      hadExtractionFailure: true,
    })).toBeUndefined();
    expect(resolveGlossaryRefreshCursorThrough({
      refreshStartedAt: startedAt,
      sampledCount: 2,
      hadExtractionFailure: false,
      isGlobalIncrementalRefresh: false,
    })).toBeUndefined();
    expect(isGlobalIncrementalGlossaryRefresh({ novelId: "novel-1" })).toBe(true);
    expect(isGlobalIncrementalGlossaryRefresh({
      novelId: "novel-1",
      episodeIds: ["episode-1"],
      sessionId: "session-1",
    })).toBe(false);
  });

  it("caps session catch-up refreshes to bound LLM work", () => {
    expect(
      resolveGlossaryRefreshSampleSize({
        sampleSize: 125,
        sinceEpisodeNumber: 10,
      }),
    ).toBe(20);
  });
});
