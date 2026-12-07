import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { env } from "@/lib/env";
import { auditLog } from "@/lib/audit";
import { getClientIp } from "@/lib/rate-limit";

export function requireAdmin(req: NextRequest): NextResponse | null {
  const adminKey = env.ADMIN_API_KEY;

  if (!adminKey) {
    if (env.NODE_ENV === "production") {
      return NextResponse.json(
        { error: "Admin access is not configured" },
        { status: 403 },
      );
    }
    return null;
  }

  const authHeader = req.headers.get("authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    return NextResponse.json(
      { error: "Missing or invalid Authorization header" },
      { status: 401 },
    );
  }

  const token = authHeader.slice(7);

  if (!timingSafeEqual(token, adminKey)) {
    const clientIp = getClientIp(req);
    auditLog("admin.access", {
      ip: clientIp === "unknown" ? undefined : clientIp,
      userAgent: req.headers.get("user-agent") ?? undefined,
    }, { success: false, reason: "invalid_key" });

    return NextResponse.json(
      { error: "Invalid admin API key" },
      { status: 403 },
    );
  }

  return null;
}

function timingSafeEqual(a: string, b: string): boolean {
  const hashA = createHash("sha256").update(a).digest();
  const hashB = createHash("sha256").update(b).digest();
  let result = 0;
  for (let i = 0; i < hashA.length; i++) {
    result |= hashA[i]! ^ hashB[i]!;
  }
  return result === 0;
}
