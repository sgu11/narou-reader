import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth/admin-guard";
import { logger } from "@/lib/logger";
import { getTranslationTrends } from "@/modules/admin/application/services";

export async function GET(req: NextRequest) {
  const denied = requireAdmin(req);
  if (denied) return denied;

  try {
    const result = await getTranslationTrends();
    return NextResponse.json(result);
  } catch (err) {
    logger.error("Failed to fetch translation trends", {
      err: err instanceof Error ? err.message : String(err),
      route: "GET /api/admin/translations/trends",
    });
    return NextResponse.json({ error: "Failed to fetch trends" }, { status: 500 });
  }
}
