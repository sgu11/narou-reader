import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import type { PublicJobStatus } from "../domain/status";

interface PublicJobStatusRow extends Record<string, unknown> {
  running_count: number;
  queued_count: number;
  failed_recent_count: number;
  last_activity_at: string | null;
  oldest_queued_at: string | null;
}

export async function getPublicJobStatus(): Promise<PublicJobStatus> {
  const db = getDb();
  const rows = await db.execute<PublicJobStatusRow>(sql`
    SELECT
      count(*) FILTER (WHERE status = 'running')::int AS running_count,
      count(*) FILTER (WHERE status = 'queued')::int AS queued_count,
      count(*) FILTER (
        WHERE status = 'failed'
          AND completed_at > now() - interval '24 hours'
      )::int AS failed_recent_count,
      max(coalesce(completed_at, started_at, created_at))::text AS last_activity_at,
      min(created_at) FILTER (WHERE status = 'queued')::text AS oldest_queued_at
    FROM job_runs
  `);
  const row = rows[0];

  return {
    running: row?.running_count ?? 0,
    queued: row?.queued_count ?? 0,
    failedRecent: row?.failed_recent_count ?? 0,
    lastActivityAt: row?.last_activity_at ?? null,
    oldestQueuedAt: row?.oldest_queued_at ?? null,
  };
}
