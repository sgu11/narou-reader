export type AdminTranslation = {
  id: string;
  episodeId: string;
  targetLanguage: string;
  provider: string;
  modelName: string;
  status: string;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: Date;
  completedAt: Date | null;
};

export type AdminTranslationWithWarnings = {
  id: string;
  episodeId: string;
  modelName: string;
  status: string;
  qualityWarnings: unknown;
  chunkCount: number | null;
  completedAt: Date | null;
};

export type ModelStats = {
  model_name: string;
  total_translations: number;
  avg_duration_ms: number;
  median_duration_ms: number;
  p95_duration_ms: number;
  avg_chars_per_second: number;
  total_cost_usd: number;
  avg_cost_usd: number;
  last_used: string;
};

export type FailureStats = {
  model_name: string;
  total: number;
  failed: number;
  failure_rate: number;
};

export type AdminJob = {
  id: string;
  jobType: string;
  entityType: string | null;
  entityId: string | null;
  status: string;
  attemptCount: number;
  payload: unknown;
  result: unknown;
  startedAt: Date | null;
  completedAt: Date | null;
  createdAt: Date;
};

export type QueueHealth = {
  status: string;
  count: number;
  avg_duration_ms: number | null;
};

export type TranslationThroughput = {
  period: string;
  translations: number;
  avg_duration_ms: number | null;
  total_cost_usd: number;
  episodes_translated: number;
};

export type RecentJob = {
  id: string;
  job_type: string;
  status: string;
  duration_ms: number | null;
  created_at: string;
};

export type SystemOverview = {
  total_novels: number;
  total_episodes: number;
  fetched_episodes: number;
  total_translations: number;
  total_subscriptions: number;
};

export type QueueLag = {
  oldest_queued_at: string | null;
  queued_count: number;
};

export type RetrySummary = {
  retried_jobs: number;
  max_attempt_count: number | null;
};
