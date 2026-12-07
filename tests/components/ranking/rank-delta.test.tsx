// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { describe, it, expect } from "vitest";
import { formatRankDelta, RankDelta } from "@/components/ranking/rank-delta";
import { render, screen } from "@testing-library/react";

describe("formatRankDelta", () => {
  it("returns a dash glyph with muted class when delta is null", () => {
    expect(formatRankDelta(null)).toEqual({ glyph: "─", className: "text-muted" });
  });

  it("returns an up-arrow with accent class for positive delta", () => {
    expect(formatRankDelta(2)).toEqual({ glyph: "▲ 2", className: "text-accent" });
    expect(formatRankDelta(1)).toEqual({ glyph: "▲ 1", className: "text-accent" });
  });

  it("returns a down-arrow with muted class for negative delta", () => {
    expect(formatRankDelta(-3)).toEqual({ glyph: "▼ 3", className: "text-muted" });
    expect(formatRankDelta(-1)).toEqual({ glyph: "▼ 1", className: "text-muted" });
  });

  it("treats zero delta as no-movement (null-shaped dash)", () => {
    const result = formatRankDelta(0);
    expect(result.glyph).toBe("▼ 0");
  });
});

describe("RankDelta component", () => {
  it("renders the dash glyph for null delta with an accessible label", () => {
    render(<RankDelta delta={null} />);
    const node = screen.getByText("─");
    expect(node).toHaveAttribute("aria-label", "no change");
  });

  it("renders the up glyph with absolute count for positive delta", () => {
    render(<RankDelta delta={5} />);
    expect(screen.getByText("▲ 5")).toBeInTheDocument();
    expect(screen.getByLabelText("up 5")).toBeInTheDocument();
  });

  it("renders the down glyph with absolute count for negative delta", () => {
    render(<RankDelta delta={-2} />);
    expect(screen.getByText("▼ 2")).toBeInTheDocument();
    expect(screen.getByLabelText("down 2")).toBeInTheDocument();
  });
});
