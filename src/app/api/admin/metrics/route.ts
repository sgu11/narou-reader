import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth/admin-guard";
import { logger } from "@/lib/logger";
import { getMetrics } from "@/modules/admin/application/services";

export async function GET(req: NextRequest) {
  const denied = requireAdmin(req);
  if (denied) return denied;

  try {
    const result = await getMetrics();
    return NextResponse.json(result);
  } catch (err) {
    logger.error("Failed to fetch admin metrics", {
      error: err instanceof Error ? err.message : "Unknown error",
    });
    return NextResponse.json({ error: "Failed to fetch metrics" }, { status: 500 });
  }
}
