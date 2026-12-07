import { describe, it, expect } from "vitest";
import { computeTitleBatchSize } from "@/lib/translate-cache";

describe("computeTitleBatchSize", () => {
  it("uses larger batches for short titles", () => {
    const titles = Array.from({ length: 100 }, (_, i) => `第${i}話`);
    expect(computeTitleBatchSize(titles)).toBeGreaterThan(25);
    expect(computeTitleBatchSize(titles)).toBeLessThanOrEqual(40);
  });

  it("shrinks the batch when any title is very long", () => {
    const long = "再会のドラゴン　　　【ライラ・ジャンヌ】".repeat(4);
    const titles = ["短いタイトル", long];
    expect(computeTitleBatchSize(titles)).toBeLessThan(25);
  });

  it("never goes below the floor or above the cap", () => {
    const extreme = "あ".repeat(2000);
    expect(computeTitleBatchSize([extreme])).toBeGreaterThanOrEqual(5);
    expect(computeTitleBatchSize([])).toBeLessThanOrEqual(40);
  });
});
