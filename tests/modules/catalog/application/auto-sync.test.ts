import { describe, it, expect } from "vitest";
import { selectEpisodesToTranslate } from "@/modules/catalog/application/auto-sync";

const ep = (id: string, episodeNumber: number, fetchStatus: string) => ({
  id,
  episodeNumber,
  fetchStatus,
});

describe("selectEpisodesToTranslate", () => {
  it("keeps only fetched episodes", () => {
    const result = selectEpisodesToTranslate(
      [ep("a", 1, "fetched"), ep("b", 2, "failed"), ep("c", 3, "pending")],
      10,
    );
    expect(result).toEqual(["a"]);
  });

  it("orders by episode number ascending", () => {
    const result = selectEpisodesToTranslate(
      [ep("c", 30, "fetched"), ep("a", 10, "fetched"), ep("b", 20, "fetched")],
      10,
    );
    expect(result).toEqual(["a", "b", "c"]);
  });

  it("caps at the per-run limit, keeping the earliest episodes", () => {
    const candidates = Array.from({ length: 80 }, (_, i) =>
      ep(`e${i + 1}`, i + 1, "fetched"),
    );
    const result = selectEpisodesToTranslate(candidates, 50);
    expect(result).toHaveLength(50);
    expect(result[0]).toBe("e1");
    expect(result[49]).toBe("e50");
  });

  it("returns empty for no candidates", () => {
    expect(selectEpisodesToTranslate([], 50)).toEqual([]);
  });
});
