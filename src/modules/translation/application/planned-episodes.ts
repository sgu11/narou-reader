import { and, eq } from 'drizzle-orm';
import type { Database, DatabaseTransaction } from '@/lib/db/client';
import { translationSessions } from '@/lib/db/schema';

export async function getPlannedEpisodeIds(db: Database | DatabaseTransaction, novelId: string) {
  const [session] = await db
    .select({
      plan: translationSessions.episodePlan,
      skipped: translationSessions.skippedIndexes,
      index: translationSessions.expectedNextIndex,
    })
    .from(translationSessions)
    .where(and(eq(translationSessions.novelId, novelId), eq(translationSessions.status, 'active')))
    .limit(1);
  const skipped = new Set(session?.skipped);
  return new Set(
    (session?.plan ?? []).filter((_, index) => index >= session.index && !skipped.has(index))
  );
}
