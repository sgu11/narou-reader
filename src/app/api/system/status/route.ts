import { NextResponse } from "next/server";
import { logger } from "@/lib/logger";
import { getPublicSystemStatus } from "@/modules/system/application/status";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return NextResponse.json(await getPublicSystemStatus(), {
      headers: {
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    logger.error("Failed to fetch public system status", {
      err: err instanceof Error ? err.message : String(err),
      route: "GET /api/system/status",
    });
    return NextResponse.json(
      { error: "Failed to fetch system status" },
      { status: 500 },
    );
  }
}
