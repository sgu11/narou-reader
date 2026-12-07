import { describe, expect, it } from "vitest";
import { selectCanonicalGlossaryRows } from "@/modules/translation/application/glossary-translation-sampling";

describe("selectCanonicalGlossaryRows", () => {
  it("uses one canonical translation per episode before legacy fallbacks", () => {
    const rows = selectCanonicalGlossaryRows([
      {
        episodeId: "ep-1",
        translationId: "old",
        isCanonical: false,
        completedAt: new Date("2026-01-01"),
      },
      {
        episodeId: "ep-1",
        translationId: "canonical",
        isCanonical: true,
        completedAt: new Date("2026-01-02"),
      },
      {
        episodeId: "ep-2",
        translationId: "newer-legacy",
        isCanonical: false,
        completedAt: new Date("2026-01-03"),
      },
      {
        episodeId: "ep-2",
        translationId: "older-legacy",
        isCanonical: false,
        completedAt: new Date("2026-01-02"),
      },
    ]);

    expect(rows.map((row) => row.translationId)).toEqual(["canonical", "newer-legacy"]);
  });

  it("honors a post-deduplication limit", () => {
    const rows = selectCanonicalGlossaryRows(
      [
        { episodeId: "ep-1", translationId: "one", isCanonical: true },
        { episodeId: "ep-2", translationId: "two", isCanonical: true },
      ],
      1,
    );
    expect(rows).toHaveLength(1);
  });
});
