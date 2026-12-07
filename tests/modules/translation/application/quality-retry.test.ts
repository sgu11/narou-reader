import { describe, it, expect } from "vitest";
import {
  countRetryableIssues,
  shouldRetryTranslation,
  type QualityWarning,
} from "@/modules/translation/application/quality-validation";

const warn = (code: string): QualityWarning => ({
  code,
  message: code,
  severity: "warning",
});

describe("shouldRetryTranslation", () => {
  it("retries on paragraph count mismatch", () => {
    expect(
      shouldRetryTranslation({
        warnings: [warn("PARAGRAPH_COUNT_MISMATCH")],
        hadApiTruncation: false,
        isChunked: false,
        attempt: 0,
      }),
    ).toBe(true);
  });

  it("retries on possible truncation and API truncation", () => {
    expect(
      shouldRetryTranslation({
        warnings: [warn("POSSIBLE_TRUNCATION")],
        hadApiTruncation: false,
        isChunked: false,
        attempt: 0,
      }),
    ).toBe(true);
    expect(
      shouldRetryTranslation({
        warnings: [],
        hadApiTruncation: true,
        isChunked: false,
        attempt: 0,
      }),
    ).toBe(true);
  });

  it("does not retry clean output or non-retryable warnings", () => {
    expect(
      shouldRetryTranslation({
        warnings: [],
        hadApiTruncation: false,
        isChunked: false,
        attempt: 0,
      }),
    ).toBe(false);
    expect(
      shouldRetryTranslation({
        warnings: [warn("GLOSSARY_MISMATCH"), warn("SUSPICIOUSLY_LONG")],
        hadApiTruncation: false,
        isChunked: false,
        attempt: 0,
      }),
    ).toBe(false);
  });

  it("never retries chunked translations or second attempts", () => {
    expect(
      shouldRetryTranslation({
        warnings: [warn("PARAGRAPH_COUNT_MISMATCH")],
        hadApiTruncation: false,
        isChunked: true,
        attempt: 0,
      }),
    ).toBe(false);
    expect(
      shouldRetryTranslation({
        warnings: [warn("PARAGRAPH_COUNT_MISMATCH")],
        hadApiTruncation: false,
        isChunked: false,
        attempt: 1,
      }),
    ).toBe(false);
  });
});

describe("countRetryableIssues", () => {
  it("counts only retryable codes", () => {
    expect(
      countRetryableIssues(
        [warn("PARAGRAPH_COUNT_MISMATCH"), warn("GLOSSARY_MISMATCH"), warn("POSSIBLE_TRUNCATION")],
        false,
      ),
    ).toBe(2);
  });

  it("counts API truncation as an issue", () => {
    expect(countRetryableIssues([], true)).toBe(1);
  });
});
