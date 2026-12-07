import { eq, desc, isNotNull, sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { translations, jobRuns } from "@/lib/db/schema";
import type {
  AdminTranslation,
  AdminTranslationWithWarnings,
  AdminJob,
  QueueHealth,
  TranslationThroughput,
  RecentJob,
  SystemOverview,
  QueueLag,
  RetrySummary,
  ModelStats,
  FailureStats,
} from "../domain/types";

export async function listTranslations(
  status: string,
  limit: number,
): Promise<AdminTranslation[]> {
  const db = getDb();
  const rows = await db
    .select({
      id: translations.id,
      episodeId: translations.episodeId,
      targetLanguage: translations.targetLanguage,
      provider: translations.provider,
      modelName: translations.modelName,
      status: translations.status,
      errorCode: translations.errorCode,
      errorMessage: translations.errorMessage,
      createdAt: translations.createdAt,
      completedAt: translations.completedAt,
    })
    .from(translations)
    .where(
      eq(
        translations.status,
        status as "queued" | "processing" | "available" | "failed",
      ),
    )
    .orderBy(desc(translations.createdAt))
    .limit(limit);
  return rows;
}

export async function listTranslationsWithWarnings(
  limit: number,
): Promise<AdminTranslationWithWarnings[]> {
  const db = getDb();
  const rows = await db
    .select({
      id: translations.id,
      episodeId: translations.episodeId,
      modelName: translations.modelName,
      status: translations.status,
      qualityWarnings: translations.qualityWarnings,
      chunkCount: translations.chunkCount,
      completedAt: translations.completedAt,
    })
    .from(translations)
    .where(isNotNull(translations.qualityWarnings))
    .orderBy(desc(translations.completedAt))
    .limit(limit);
  return rows;
}

export async function listJobs(
  status: string | null,
  limit: number,
): Promise<AdminJob[]> {
  const db = getDb();
  let query = db.select().from(jobRuns).$dynamic();

  if (status) {
    query = query.where(
      eq(jobRuns.status, status as "queued" | "running" | "completed" | "failed"),
    );
  }

  const rows = await query.orderBy(desc(jobRuns.createdAt)).limit(limit);
  return rows.map((row) => ({
    id: row.id,
    jobType: row.jobType,
    entityType: row.entityType,
    entityId: row.entityId,
    status: row.status,
    attemptCount: row.attemptCount,
    payload: row.payloadJson,
    result: row.resultJson,
    startedAt: row.startedAt,
    completedAt: row.completedAt,
    createdAt: row.createdAt,
  }));
}

export async function getQueueHealth(): Promise<QueueHealth[]> {
  const db = getDb();
  return db.execute<QueueHealth>(sql`
    SELECT
      status,
      count(*)::int AS count,
      round(avg(
        CASE WHEN completed_at IS NOT NULL AND started_at IS NOT NULL
        THEN extract(epoch FROM (completed_at - started_at)) * 1000
        ELSE NULL END
      ))::int AS avg_duration_ms
    FROM job_runs
    GROUP BY status
    ORDER BY
      CASE status
        WHEN 'running' THEN 1
        WHEN 'queued' THEN 2
        WHEN 'failed' THEN 3
        WHEN 'completed' THEN 4
      END
  `);
}

export async function getTranslationThroughput(): Promise<TranslationThroughput[]> {
  const db = getDb();
  return db.execute<TranslationThroughput>(sql`
    SELECT * FROM (
      SELECT
        '24h' AS period,
        count(*)::int AS translations,
        round(avg(duration_ms))::int AS avg_duration_ms,
        round(coalesce(sum(estimated_cost_usd), 0)::numeric, 4) AS total_cost_usd,
        count(DISTINCT episode_id)::int AS episodes_translated
      FROM translations
      WHERE status = 'available' AND completed_at > now() - interval '24 hours'
      UNION ALL
      SELECT
        '7d' AS period,
        count(*)::int AS translations,
        round(avg(duration_ms))::int AS avg_duration_ms,
        round(coalesce(sum(estimated_cost_usd), 0)::numeric, 4) AS total_cost_usd,
        count(DISTINCT episode_id)::int AS episodes_translated
      FROM translations
      WHERE status = 'available' AND completed_at > now() - interval '7 days'
      UNION ALL
      SELECT
        'all' AS period,
        count(*)::int AS translations,
        round(avg(duration_ms))::int AS avg_duration_ms,
        round(coalesce(sum(estimated_cost_usd), 0)::numeric, 4) AS total_cost_usd,
        count(DISTINCT episode_id)::int AS episodes_translated
      FROM translations
      WHERE status = 'available'
    ) sub
    ORDER BY CASE period WHEN '24h' THEN 1 WHEN '7d' THEN 2 ELSE 3 END
  `);
}

export async function getRecentJobs(): Promise<RecentJob[]> {
  const db = getDb();
  return db.execute<RecentJob>(sql`
    SELECT
      id,
      job_type,
      status,
      CASE WHEN completed_at IS NOT NULL AND started_at IS NOT NULL
        THEN round(extract(epoch FROM (completed_at - started_at)) * 1000)::int
        ELSE NULL END AS duration_ms,
      created_at::text
    FROM job_runs
    ORDER BY created_at DESC
    LIMIT 10
  `);
}

export async function getSystemOverview(): Promise<SystemOverview[]> {
  const db = getDb();
  return db.execute<SystemOverview>(sql`
    SELECT
      (SELECT count(*)::int FROM novels) AS total_novels,
      (SELECT count(*)::int FROM episodes) AS total_episodes,
      (SELECT count(*)::int FROM episodes WHERE fetch_status = 'fetched') AS fetched_episodes,
      (SELECT count(*)::int FROM translations WHERE status = 'available') AS total_translations,
      (SELECT count(*)::int FROM subscriptions WHERE is_active = true) AS total_subscriptions
  `);
}

export async function getQueueLag(): Promise<QueueLag[]> {
  const db = getDb();
  return db.execute<QueueLag>(sql`
    SELECT
      min(created_at)::text AS oldest_queued_at,
      count(*)::int AS queued_count
    FROM job_runs
    WHERE status = 'queued'
  `);
}

export async function getRetrySummary(): Promise<RetrySummary[]> {
  const db = getDb();
  return db.execute<RetrySummary>(sql`
    SELECT
      count(*) FILTER (WHERE attempt_count > 1)::int AS retried_jobs,
      max(attempt_count)::int AS max_attempt_count
    FROM job_runs
  `);
}

export async function getModelStats(): Promise<ModelStats[]> {
  const db = getDb();
  return db.execute<ModelStats>(sql`
    SELECT
      t.model_name,
      count(*)::int AS total_translations,
      round(avg(t.duration_ms))::int AS avg_duration_ms,
      round(percentile_cont(0.5) WITHIN GROUP (ORDER BY t.duration_ms))::int AS median_duration_ms,
      round(percentile_cont(0.95) WITHIN GROUP (ORDER BY t.duration_ms))::int AS p95_duration_ms,
      round(avg(
        CASE WHEN length(trim(e.normalized_text_ja)) > 0 AND t.duration_ms > 0
        THEN length(trim(e.normalized_text_ja))::numeric / (t.duration_ms::numeric / 1000)
        ELSE NULL END
      ))::int AS avg_chars_per_second,
      round(coalesce(sum(t.estimated_cost_usd), 0)::numeric, 4) AS total_cost_usd,
      round(coalesce(avg(t.estimated_cost_usd), 0)::numeric, 6) AS avg_cost_usd,
      max(t.completed_at)::text AS last_used
    FROM translations t
    JOIN episodes e ON e.id = t.episode_id
    WHERE t.status = 'available'
      AND t.duration_ms IS NOT NULL
      AND t.duration_ms > 0
    GROUP BY t.model_name
    ORDER BY count(*) DESC
  `);
}

export async function getRecentFailureStats(): Promise<FailureStats[]> {
  const db = getDb();
  return db.execute<FailureStats>(sql`
    SELECT
      model_name,
      count(*)::int AS total,
      count(*) FILTER (WHERE status = 'failed')::int AS failed,
      round(
        count(*) FILTER (WHERE status = 'failed')::numeric / NULLIF(count(*), 0) * 100, 1
      ) AS failure_rate
    FROM translations
    WHERE created_at > now() - interval '24 hours'
    GROUP BY model_name
    ORDER BY count(*) DESC
  `);
}
