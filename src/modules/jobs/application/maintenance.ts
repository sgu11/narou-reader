import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { logger } from "@/lib/logger";
import type { JobExecutionGuard } from "./job-queue";

const SUPERSEDED_TRANSLATION_RETENTION_DAYS = 30;
const ABANDONED_TRANSLATION_RETENTION_DAYS = 90;
const JOB_RUN_RETENTION_DAYS = 90;

export interface MaintenancePruneResult {
  prunedTranslations: number;
  prunedJobRuns: number;
}

export async function pruneOldRecords(
  guard?: JobExecutionGuard,
): Promise<MaintenancePruneResult> {
  const db = getDb();

  await guard?.assertLease();
  const prunedSupersededRows = await db.execute(sql`
    DELETE FROM translations
    WHERE id IN (
      SELECT id FROM (
        SELECT
          id,
          row_number() OVER (
            PARTITION BY episode_id, target_language
            ORDER BY created_at DESC
          ) AS rn
        FROM translations
        WHERE is_canonical = false
          AND status = 'available'
          AND created_at < now() - make_interval(days => ${SUPERSEDED_TRANSLATION_RETENTION_DAYS})
      ) ranked
      WHERE ranked.rn > 1
    )
    RETURNING id
  `);

  await guard?.assertLease();
  const prunedAbandonedRows = await db.execute(sql`
    DELETE FROM translations
    WHERE is_canonical = false
      AND status IN ('failed', 'queued')
      AND updated_at < now() - make_interval(days => ${ABANDONED_TRANSLATION_RETENTION_DAYS})
    RETURNING id
  `);

  await guard?.assertLease();
  const prunedJobRunRows = await db.execute(sql`
    DELETE FROM job_runs
    WHERE status IN ('completed', 'failed')
      AND updated_at < now() - make_interval(days => ${JOB_RUN_RETENTION_DAYS})
    RETURNING id
  `);

  const result = {
    prunedTranslations: prunedSupersededRows.length + prunedAbandonedRows.length,
    prunedJobRuns: prunedJobRunRows.length,
  };

  logger.info("Maintenance prune completed", result);
  return result;
}
