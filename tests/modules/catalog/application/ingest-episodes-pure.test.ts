import { describe, it, expect } from "vitest";
import { sourceTimestampUnchanged } from "@/modules/catalog/application/ingest-episodes";

describe("sourceTimestampUnchanged (V5.3 per-episode prefilter)", () => {
  it("returns false when the source exposes no timestamp", () => {
    expect(sourceTimestampUnchanged(undefined, new Date("2026-07-01T00:00:00Z"))).toBe(false);
    expect(sourceTimestampUnchanged(null, new Date("2026-07-01T00:00:00Z"))).toBe(false);
  });

  it("returns false when nothing is stored yet (first reconcile)", () => {
    expect(sourceTimestampUnchanged("2026-07-01T00:00:00Z", null)).toBe(false);
  });

  it("returns true when upstream and stored timestamps match exactly", () => {
    const ts = "2026-07-15T12:34:56Z";
    expect(sourceTimestampUnchanged(ts, new Date(ts))).toBe(true);
  });

  it("returns false when upstream is newer than stored", () => {
    expect(
      sourceTimestampUnchanged(
        "2026-07-20T00:00:00Z",
        new Date("2026-07-15T00:00:00Z"),
      ),
    ).toBe(false);
  });

  it("returns false when upstream is older than stored (conservative — refetch)", () => {
    expect(
      sourceTimestampUnchanged(
        "2026-07-10T00:00:00Z",
        new Date("2026-07-15T00:00:00Z"),
      ),
    ).toBe(false);
  });

  it("returns false when upstream is unparseable garbage", () => {
    expect(
      sourceTimestampUnchanged("not-a-date", new Date("2026-07-15T00:00:00Z")),
    ).toBe(false);
    expect(sourceTimestampUnchanged("", new Date("2026-07-15T00:00:00Z"))).toBe(false);
  });

  it("accepts the alphapolis upTime shape (space-separated, no Z)", () => {
    const raw = "2026-07-15 12:34:56";
    const stored = new Date(raw);
    expect(sourceTimestampUnchanged(raw, stored)).toBe(true);
  });
});
