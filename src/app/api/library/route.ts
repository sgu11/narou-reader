import { NextResponse } from "next/server";
import { logger } from "@/lib/logger";
import {
  DEFAULT_LIBRARY_PAGE_SIZE,
  MAX_LIBRARY_PAGE_SIZE,
  getLibrary,
  isLibraryFilter,
} from "@/modules/library/application/get-library";

function parseBoundedInteger(
  value: string | null,
  fallback: number,
  min: number,
  max: number,
): number | null {
  if (value == null) return fallback;
  if (!/^\d+$/.test(value)) return null;

  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    return null;
  }
  return parsed;
}

function parseBoolean(value: string | null): boolean | null {
  if (value == null) return false;
  if (value === "true") return true;
  if (value === "false") return false;
  return null;
}

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const limit = parseBoundedInteger(
      url.searchParams.get("limit"),
      DEFAULT_LIBRARY_PAGE_SIZE,
      1,
      MAX_LIBRARY_PAGE_SIZE,
    );
    const offset = parseBoundedInteger(
      url.searchParams.get("offset"),
      0,
      0,
      Number.MAX_SAFE_INTEGER,
    );
    const filter = url.searchParams.get("filter") ?? "all";
    const includeFilterCounts = parseBoolean(
      url.searchParams.get("includeFilterCounts"),
    );

    if (limit == null || offset == null) {
      return NextResponse.json(
        { error: `limit must be 1-${MAX_LIBRARY_PAGE_SIZE} and offset must be a non-negative integer` },
        { status: 400 },
      );
    }

    if (!isLibraryFilter(filter)) {
      return NextResponse.json(
        { error: "filter must be one of: all, reading, new, completed, pending" },
        { status: 400 },
      );
    }

    if (includeFilterCounts == null) {
      return NextResponse.json(
        { error: "includeFilterCounts must be true or false" },
        { status: 400 },
      );
    }

    const library = await getLibrary({
      limit,
      offset,
      filter,
      includeFilterCounts,
    });
    return NextResponse.json(library);
  } catch (err) {
    logger.error("Failed to fetch library", {
      err: err instanceof Error ? err.message : String(err),
      route: "GET /api/library",
    });
    return NextResponse.json({ error: "Failed to fetch library" }, { status: 500 });
  }
}
