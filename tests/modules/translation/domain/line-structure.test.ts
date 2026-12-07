import { describe, expect, it } from "vitest";
import {
  getTranslationLineStructure,
  hasMatchingLineStructure,
  normalizeProviderTranslationText,
  splitTranslationLines,
} from "@/modules/translation/domain/line-structure";

describe("translation line structure", () => {
  it("retains single newlines, blank lines, and a terminal newline", () => {
    const segments = splitTranslationLines("A\n\nB\n");
    expect(segments.map((segment) => segment.text)).toEqual(["A", "", "B", ""]);
    expect(getTranslationLineStructure("A\n\nB\n")).toMatchObject({
      lineCount: 4,
      blankLineIndexes: [1, 3],
      endsWithNewline: true,
    });
  });

  it("distinguishes same-count text with a moved blank line", () => {
    expect(hasMatchingLineStructure("A\n\nB", "가\n\n나")).toBe(true);
    expect(hasMatchingLineStructure("A\n\nB", "가\n나\n")).toBe(false);
  });

  it("does not trim source-required boundary newlines from provider output", () => {
    expect(normalizeProviderTranslationText("\n가\n", "\nA\n")).toBe("\n가\n");
    expect(normalizeProviderTranslationText("\n가\n", "A")).toBe("가");
  });
});
