import { describe, it, expect } from "vitest";
import {
  formatSectionMeta,
  formatAge,
  formatLatency,
} from "@/components/ranking/section-meta";

describe("formatAge", () => {
  it("renders sub-minute ages in seconds", () => {
    expect(formatAge(0)).toBe("0s");
    expect(formatAge(45)).toBe("45s");
  });

  it("rounds to minutes under an hour", () => {
    expect(formatAge(60)).toBe("1 min");
    expect(formatAge(125)).toBe("2 min");
    expect(formatAge(1800)).toBe("30 min");
  });

  it("rounds to hours past an hour", () => {
    expect(formatAge(3600)).toBe("1h");
    expect(formatAge(7200)).toBe("2h");
  });
});

describe("formatLatency", () => {
  it("renders sub-second latency in milliseconds", () => {
    expect(formatLatency(0)).toBe("0ms");
    expect(formatLatency(750)).toBe("750ms");
  });

  it("renders seconds with two decimals past 1000ms", () => {
    expect(formatLatency(1500)).toBe("1.50s");
    expect(formatLatency(42130)).toBe("42.13s");
  });
});

describe("formatSectionMeta", () => {
  const now = Date.now();

  it("falls back to sourceLabel when meta is absent", () => {
    expect(formatSectionMeta({}, "Syosetu")).toBe("Syosetu");
  });

  it("falls back to sourceLabel when meta has neither timestamp nor latency", () => {
    expect(
      formatSectionMeta(
        { meta: { lastFetchedAt: null, latencyMs: null, cacheHit: null, upstreamStatus: null } },
        "Kakuyomu",
      ),
    ).toBe("Kakuyomu");
  });

  it("renders 'cached N min ago · latency' on a cache hit with timestamp", () => {
    const threeMinutesAgo = new Date(now - 3 * 60 * 1000).toISOString();
    const result = formatSectionMeta(
      {
        meta: {
          lastFetchedAt: threeMinutesAgo,
          latencyMs: 1500,
          cacheHit: true,
          upstreamStatus: null,
        },
      },
      "Syosetu",
    );
    expect(result).toBe("cached 3 min ago · 1.50s");
  });

  it("renders 'just now · latency' on a fresh fetch (cacheHit false/null)", () => {
    const justNow = new Date(now - 2_000).toISOString();
    const result = formatSectionMeta(
      {
        meta: {
          lastFetchedAt: justNow,
          latencyMs: 800,
          cacheHit: false,
          upstreamStatus: null,
        },
      },
      "Syosetu",
    );
    expect(result).toBe("just now · 800ms");
  });

  it("renders latency-only when lastFetchedAt is missing", () => {
    const result = formatSectionMeta(
      {
        meta: {
          lastFetchedAt: null,
          latencyMs: 320,
          cacheHit: null,
          upstreamStatus: null,
        },
      },
      "AlphaPolis",
    );
    expect(result).toBe("320ms");
  });

  it("ignores an unparseable lastFetchedAt and falls through to latency", () => {
    const result = formatSectionMeta(
      {
        meta: {
          lastFetchedAt: "not-a-date",
          latencyMs: 320,
          cacheHit: true,
          upstreamStatus: null,
        },
      },
      "AlphaPolis",
    );
    expect(result).toBe("320ms");
  });
});
