import { NextRequest, NextResponse } from "next/server";
import {
  NovelNotFoundError,
  subscribeToNovel,
  unsubscribeFromNovel,
} from "@/modules/library/application/subscribe";
import { logger } from "@/lib/logger";
import { isValidUuid } from "@/lib/validation";
import { rateLimit } from "@/lib/rate-limit";

interface Ctx {
  params: Promise<{ novelId: string }>;
}

const RATE_LIMIT = { limit: 30, windowSeconds: 60 };

function invalidNovelId(): NextResponse {
  return NextResponse.json({ error: "Invalid novel ID" }, { status: 400 });
}

export async function POST(req: NextRequest, ctx: Ctx) {
  const limited = await rateLimit(req, RATE_LIMIT, "library-subscribe");
  if (limited) return limited;

  try {
    const { novelId } = await ctx.params;
    if (!isValidUuid(novelId)) {
      return invalidNovelId();
    }
    const result = await subscribeToNovel(novelId);
    return NextResponse.json(result, { status: result.isNew ? 201 : 200 });
  } catch (err) {
    if (err instanceof NovelNotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    logger.error("Subscribe failed", {
      err: err instanceof Error ? err.message : String(err),
      route: "POST /api/library/:novelId/subscribe",
    });
    return NextResponse.json({ error: "Subscribe failed" }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest, ctx: Ctx) {
  const limited = await rateLimit(req, RATE_LIMIT, "library-unsubscribe");
  if (limited) return limited;

  try {
    const { novelId } = await ctx.params;
    if (!isValidUuid(novelId)) {
      return invalidNovelId();
    }
    const removed = await unsubscribeFromNovel(novelId);

    if (!removed) {
      return NextResponse.json(
        { error: "No active subscription found" },
        { status: 404 },
      );
    }

    return NextResponse.json({ ok: true });
  } catch (err) {
    logger.error("Unsubscribe failed", {
      err: err instanceof Error ? err.message : String(err),
      route: "DELETE /api/library/:novelId/subscribe",
    });
    return NextResponse.json({ error: "Unsubscribe failed" }, { status: 500 });
  }
}
