import { describe, it, expect } from "vitest";
import { rankDelta } from "@/modules/catalog/application/ranking-snapshots";

describe("rankDelta", () => {
  it("returns null when there is no previous snapshot", () => {
    expect(rankDelta(1, undefined)).toBeNull();
  });

  it("returns null when the rank is unchanged", () => {
    expect(rankDelta(5, 5)).toBeNull();
  });

  it("returns a positive delta when rank improved (lower number)", () => {
    expect(rankDelta(3, 5)).toBe(2);
    expect(rankDelta(1, 10)).toBe(9);
  });

  it("returns a negative delta when rank worsened (higher number)", () => {
    expect(rankDelta(5, 3)).toBe(-2);
    expect(rankDelta(10, 1)).toBe(-9);
  });
});
