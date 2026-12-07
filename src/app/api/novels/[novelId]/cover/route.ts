import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { novels } from "@/lib/db/schema";
import { rateLimit } from "@/lib/rate-limit";
import { isValidUuid } from "@/lib/validation";
import { logger } from "@/lib/logger";

const RATE_LIMIT = { limit: 20, windowSeconds: 60 };
const MAX_URL_LENGTH = 2048;

function validateCoverUrl(value: unknown): { ok: true; url: string | null } | { ok: false; error: string } {
  if (value === null || value === undefined || value === "") {
    return { ok: true, url: null };
  }
  if (typeof value !== "string") {
    return { ok: false, error: "coverImageUrl must be a string or null" };
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return { ok: true, url: null };
  }
  if (trimmed.length > MAX_URL_LENGTH) {
    return { ok: false, error: `coverImageUrl too long (max ${MAX_URL_LENGTH})` };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "coverImageUrl is not a valid URL" };
  }
  if (parsed.protocol !== "https:") {
    return { ok: false, error: "coverImageUrl must use https" };
  }
  return { ok: true, url: parsed.toString() };
}

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ novelId: string }> },
) {
  const limited = await rateLimit(request, RATE_LIMIT, "novel-cover");
  if (limited) return limited;

  const { novelId } = await params;
  if (!isValidUuid(novelId)) {
    return NextResponse.json({ error: "Invalid novel ID" }, { status: 400 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const raw = (body as Record<string, unknown> | null)?.coverImageUrl ?? null;
  const validation = validateCoverUrl(raw);
  if (!validation.ok) {
    return NextResponse.json({ error: validation.error }, { status: 400 });
  }

  try {
    const db = getDb();
    const [updated] = await db
      .update(novels)
      .set({ coverImageUrl: validation.url, updatedAt: new Date() })
      .where(eq(novels.id, novelId))
      .returning({ id: novels.id, coverImageUrl: novels.coverImageUrl });

    if (!updated) {
      return NextResponse.json({ error: "Novel not found" }, { status: 404 });
    }

    return NextResponse.json({ ok: true, coverImageUrl: updated.coverImageUrl });
  } catch (err) {
    logger.error("Failed to update novel cover", {
      novelId,
      err: err instanceof Error ? err.message : String(err),
    });
    return NextResponse.json({ error: "Failed to update cover" }, { status: 500 });
  }
}
