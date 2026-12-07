import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

async function source(path: string): Promise<string> {
  return readFile(resolve(ROOT, path), "utf8");
}

describe("SSR render safety", () => {
  it("keeps reader payload title lookup cache-only", async () => {
    const text = await source("src/modules/reader/application/get-reader-payload.ts");

    expect(text).toContain("lookupCachedTranslations");
    expect(text).not.toContain("translateTexts");
    expect(text).not.toContain("...tocRows.map");
  });

  it("keeps continue-reading title lookup cache-only", async () => {
    const text = await source("src/modules/library/application/get-library.ts");

    expect(text).toContain("lookupCachedTranslations");
    expect(text).not.toContain("translateTexts");
  });
});
