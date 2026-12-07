import { and, eq, sql } from "drizzle-orm";
import { getDb, type Database } from "@/lib/db/client";
import { translationSessions } from "@/lib/db/schema";

export const GLOSSARY_SESSION_UNCLAIMED_RECHECK_MS = 30_000;

type SessionLookupDatabase = Pick<Database, "select">;
export type GlossaryMutationTransaction = Parameters<
  Parameters<Database["transaction"]>[0]
>[0];

export class GlossarySessionActiveError extends Error {
  constructor(
    readonly sessionId: string,
    readonly delayMs: number,
  ) {
    super("Glossary work is deferred until the active translation session finishes");
    this.name = "GlossarySessionActiveError";
  }
}

/**
 * Session admission and glossary writes share this transaction lock so each new session freezes
 * one glossary version.
 */
export function glossaryMutationLockKey(novelId: string): string {
  return `translation-glossary:${novelId}`;
}

export async function lockGlossaryMutation(
  tx: GlossaryMutationTransaction,
  novelId: string,
): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext(${glossaryMutationLockKey(novelId)}))`,
  );
}

export function getGlossarySessionDeferralDelay(
  leaseExpiresAt: Date | null,
  now: Date = new Date(),
): number {
  if (!leaseExpiresAt) return GLOSSARY_SESSION_UNCLAIMED_RECHECK_MS;
  if (leaseExpiresAt <= now) return GLOSSARY_SESSION_UNCLAIMED_RECHECK_MS;
  return Math.max(1_000, leaseExpiresAt.getTime() - now.getTime() + 100);
}

export async function findActiveGlossarySessionDeferral(
  novelId: string,
  now: Date = new Date(),
  db: SessionLookupDatabase = getDb(),
): Promise<{ sessionId: string; delayMs: number } | null> {
  const [activeSession] = await db
    .select({
      id: translationSessions.id,
      leaseExpiresAt: translationSessions.leaseExpiresAt,
    })
    .from(translationSessions)
    .where(
      and(
        eq(translationSessions.novelId, novelId),
        eq(translationSessions.status, "active"),
      ),
    )
    .limit(1);

  if (!activeSession) return null;
  return {
    sessionId: activeSession.id,
    delayMs: getGlossarySessionDeferralDelay(activeSession.leaseExpiresAt, now),
  };
}

export async function assertNoActiveGlossarySession(
  novelId: string,
  db?: SessionLookupDatabase,
): Promise<void> {
  const activeSession = await findActiveGlossarySessionDeferral(
    novelId,
    new Date(),
    db,
  );
  if (activeSession) {
    throw new GlossarySessionActiveError(
      activeSession.sessionId,
      activeSession.delayMs,
    );
  }
}

export async function lockGlossaryMutationAndAssertNoActiveSession(
  tx: GlossaryMutationTransaction,
  novelId: string,
): Promise<void> {
  await lockGlossaryMutation(tx, novelId);
  await assertNoActiveGlossarySession(novelId, tx);
}
