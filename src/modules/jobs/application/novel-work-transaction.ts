import { sql } from 'drizzle-orm';
import { getDb, type DatabaseTransaction } from '@/lib/db/client';
import { logger } from '@/lib/logger';
import type { JobExecutionGuard } from './job-queue';

export interface JobAdmission {
  db: DatabaseTransaction;
  afterCommit: (deliver: () => void | Promise<void>) => void;
}

export async function lockNovelWork(db: DatabaseTransaction, novelId: string): Promise<void> {
  await db.execute(sql`select pg_advisory_xact_lock(hashtext('novel-work'), hashtext(${novelId}))`);
}

/** Commits domain and queue changes together, then runs delivery callbacks. */
export async function withNovelWork<T>(
  novelId: string,
  run: (admission: JobAdmission) => Promise<T>,
  parent?: JobExecutionGuard
): Promise<T> {
  const deliveries: Array<() => void | Promise<void>> = [];
  const result = await getDb().transaction(async (db) => {
    await lockNovelWork(db, novelId);
    await parent?.assertLease(db);
    return run({ db, afterCommit: (deliver) => deliveries.push(deliver) });
  });
  for (const deliver of deliveries) {
    try {
      await deliver();
    } catch (error) {
      logger.warn('Durable novel job notification failed', {
        novelId,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  }
  return result;
}
