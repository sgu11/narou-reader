import { getDb } from "@/lib/db/client";
import { translations } from "@/lib/db/schema";
import { and, eq, lt, isNull, or } from "drizzle-orm";
import { logger } from "@/lib/logger";

export const STALE_AFTER_MS = 10 * 60 * 1000;

export const STARTUP_STALE_AFTER_MS = STALE_AFTER_MS;

async function recoverWithCutoff(cutoff: Date, reason: string): Promise<number> {
  const db = getDb();
  const now = new Date();
  const result = await db
    .update(translations)
    .set({
      status: "failed",
      errorCode: "STALE_RECOVERY",
      errorMessage: reason,
      processingToken: null,
      processingLeaseExpiresAt: null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(translations.status, "processing"),
        or(
          and(
            isNull(translations.processingLeaseExpiresAt),
            or(
              isNull(translations.processingStartedAt),
              lt(translations.processingStartedAt, cutoff),
            ),
          ),
          lt(translations.processingLeaseExpiresAt, now),
        ),
      ),
    )
    .returning({ id: translations.id });
  if (result.length > 0) {
    logger.warn("Recovered stale processing translations", {
      count: result.length,
      reason,
    });
  }
  return result.length;
}

export async function recoverStaleTranslations(): Promise<number> {
  return recoverWithCutoff(
    new Date(Date.now() - STALE_AFTER_MS),
    "Translation timed out — process likely crashed mid-flight",
  );
}

export async function recoverAbandonedTranslationsAtStartup(): Promise<number> {
  return recoverStaleTranslations();
}
