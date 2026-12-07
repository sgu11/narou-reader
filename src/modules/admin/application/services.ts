import { getMetricCounters } from '@/lib/ops-metrics';
import type {
  QueueHealth,
  TranslationThroughput,
  RecentJob,
  SystemOverview,
  RetrySummary,
  ModelStats,
  FailureStats,
} from '../domain/types';
import * as queries from '../infra/queries';

export interface TranslationsResult {
  translations: {
    id: string;
    episodeId: string;
    targetLanguage: string;
    provider: string;
    modelName: string;
    status: string;
    errorCode: string | null;
    errorMessage: string | null;
    createdAt: string;
    completedAt: string | null;
  }[];
  count: number;
}

export async function listTranslations(status: string, limit: number): Promise<TranslationsResult> {
  const rows = await queries.listTranslations(status, limit);
  return {
    translations: rows.map((row) => ({
      ...row,
      createdAt: row.createdAt.toISOString(),
      completedAt: row.completedAt?.toISOString() ?? null,
    })),
    count: rows.length,
  };
}

export interface QualityWarningsResult {
  translations: {
    id: string;
    episodeId: string;
    modelName: string;
    status: string;
    qualityWarnings: unknown;
    chunkCount: number | null;
    completedAt: string | null;
  }[];
  count: number;
}

export async function listTranslationsWithWarnings(limit: number): Promise<QualityWarningsResult> {
  const rows = await queries.listTranslationsWithWarnings(limit);
  return {
    translations: rows.map((row) => ({
      ...row,
      completedAt: row.completedAt?.toISOString() ?? null,
    })),
    count: rows.length,
  };
}

export interface JobsResult {
  jobs: {
    id: string;
    jobType: string;
    entityType: string | null;
    entityId: string | null;
    status: string;
    attemptCount: number;
    payload: unknown;
    result: unknown;
    startedAt: string | null;
    completedAt: string | null;
    createdAt: string;
  }[];
  count: number;
}

export async function listJobs(status: string | null, limit: number): Promise<JobsResult> {
  const rows = await queries.listJobs(status, limit);
  return {
    jobs: rows.map((row) => ({
      ...row,
      startedAt: row.startedAt?.toISOString() ?? null,
      completedAt: row.completedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
    })),
    count: rows.length,
  };
}

export interface TranslationTrendsResult {
  modelStats: ModelStats[];
  recentFailures: FailureStats[];
}

export async function getTranslationTrends(): Promise<TranslationTrendsResult> {
  const [modelStats, recentFailures] = await Promise.all([
    queries.getModelStats(),
    queries.getRecentFailureStats(),
  ]);
  return { modelStats, recentFailures };
}

export interface MetricsResult {
  queueHealth: QueueHealth[];
  queueLag: {
    queuedCount: number;
    oldestQueuedAt: string | null;
    oldestQueuedAgeMs: number;
  };
  translationThroughput: TranslationThroughput[];
  recentJobs: RecentJob[];
  retries: RetrySummary;
  counters: Record<string, number>;
  system: SystemOverview | null;
}

export async function getMetrics(): Promise<MetricsResult> {
  const [
    queueHealth,
    translationThroughput,
    recentActivity,
    systemOverview,
    queueLag,
    retrySummary,
    metricsCounters,
  ] = await Promise.all([
    queries.getQueueHealth(),
    queries.getTranslationThroughput(),
    queries.getRecentJobs(),
    queries.getSystemOverview(),
    queries.getQueueLag(),
    queries.getRetrySummary(),
    getMetricCounters([
      'rate_limit.hit',
      'request_dedupe.hit',
      'llm.error',
      'openrouter.error',
      'jobs.retry',
      'jobs.recovered_stale',
    ]),
  ]);

  const queueLagRow = queueLag[0] ?? null;
  const oldestQueuedAt = queueLagRow?.oldest_queued_at
    ? new Date(queueLagRow.oldest_queued_at)
    : null;

  return {
    queueHealth: [...queueHealth],
    queueLag: {
      queuedCount: queueLagRow?.queued_count ?? 0,
      oldestQueuedAt: oldestQueuedAt?.toISOString() ?? null,
      oldestQueuedAgeMs: oldestQueuedAt ? Math.max(0, Date.now() - oldestQueuedAt.getTime()) : 0,
    },
    translationThroughput: [...translationThroughput],
    recentJobs: [...recentActivity],
    retries: retrySummary[0] ?? { retried_jobs: 0, max_attempt_count: 0 },
    counters: metricsCounters,
    system: systemOverview[0] ?? null,
  };
}
