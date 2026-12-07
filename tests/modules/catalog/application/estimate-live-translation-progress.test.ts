import { afterEach, describe, expect, it, vi } from "vitest";
import { estimateFromSamples } from "@/modules/catalog/application/estimate-live-translation-progress";

describe("estimateFromSamples", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("uses a size-similar median and clamps incomplete work below 100 percent", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-30T00:00:05.000Z"));

    const estimate = estimateFromSamples(
      1_000,
      new Date("2026-07-30T00:00:00.000Z"),
      [
        { modelName: "model-a", sourceChars: 900, durationMs: 9_000 },
        { modelName: "model-a", sourceChars: 1_000, durationMs: 10_000 },
        { modelName: "model-a", sourceChars: 1_100, durationMs: 11_000 },
        { modelName: "model-a", sourceChars: 10_000, durationMs: 1_000 },
      ],
    );

    expect(estimate).toEqual({ progressPercent: 50 });
  });

  it("returns null when there is no usable completed-work sample", () => {
    expect(
      estimateFromSamples(100, new Date(), [
        { modelName: "model-a", sourceChars: 0, durationMs: 1_000 },
      ]),
    ).toBeNull();
  });
});
