import { describe, expect, it } from "vitest";
import { isLibraryFilter } from "@/modules/library/application/get-library";

describe("isLibraryFilter", () => {
  it("accepts every supported filter", () => {
    for (const filter of ["all", "reading", "new", "completed", "pending"]) {
      expect(isLibraryFilter(filter)).toBe(true);
    }
  });

  it("rejects unknown and absent values", () => {
    expect(isLibraryFilter("everything")).toBe(false);
    expect(isLibraryFilter(null)).toBe(false);
    expect(isLibraryFilter(undefined)).toBe(false);
  });
});
