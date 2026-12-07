import { NextResponse } from "next/server";
import { env } from "@/lib/env";

/** Replaces internal error messages with the fallback for production 5xx responses. */
export function apiError(
  err: unknown,
  fallbackMessage: string,
  status = 500,
): NextResponse {
  const message = err instanceof Error ? err.message : String(err);

  if (env.NODE_ENV === "production" && status >= 500) {
    console.error(`[API Error] ${fallbackMessage}:`, message);
    return NextResponse.json({ error: fallbackMessage }, { status });
  }

  return NextResponse.json({ error: message }, { status });
}
