export type TranslationQueueKind = 'session' | 'episode' | 'batch';

export const TRANSLATION_QUEUE_PRIORITY = {
  new: 0,
  retranslation: 1,
  correction: 2,
} as const;

export type TranslationQueuePriority =
  (typeof TRANSLATION_QUEUE_PRIORITY)[keyof typeof TRANSLATION_QUEUE_PRIORITY];

export interface TranslationQueueItem {
  kind: TranslationQueueKind;
  id: string;
  novelId: string;
  novelTitleJa: string;
  novelTitleKo: string | null;
  episodeNumber: number | null;
  modelName: string | null;
  status: 'queued' | 'running' | 'stalled';
  priority: TranslationQueuePriority;
  completedEpisodes: number;
  failedEpisodes: number;
  skippedEpisodes: number;
  remainingEpisodes: number;
  totalEpisodes: number;
  createdAt: string;
}

export interface TranslationQueue {
  total: number;
  queued: number;
  running: number;
  remainingEpisodes: number;
  stalled: number;
  items: TranslationQueueItem[];
  backgroundJobs?: BackgroundQueueJob[];
}

export const BACKGROUND_QUEUE_JOB_TYPES = [
  'catalog.ingest-all',
  'glossary.generate',
  'glossary.bootstrap',
  'glossary.regenerate',
  'glossary.spelling-review',
  'translation.glossary-repair',
  'translation.semantic-audit',
] as const;

export interface BackgroundQueueJob {
  id: string;
  jobType: (typeof BACKGROUND_QUEUE_JOB_TYPES)[number];
  novelId: string;
  novelTitleJa: string;
  novelTitleKo: string | null;
  status: 'queued' | 'running';
  stage: string | null;
  processed: number | null;
  total: number | null;
  createdAt: string;
}

export interface TranslationQueueChild {
  episodeId: string;
  episodeNumber: number | null;
  titleJa: string | null;
  titleKo: string | null;
  index: number;
  status: 'queued' | 'running' | 'finished' | 'skipped' | 'stalled';
  outcome: 'available' | 'failed' | null;
  cancellable: boolean;
}

export interface TranslationQueueChildren {
  total: number;
  offset: number;
  items: TranslationQueueChild[];
}

export type TranslationQueueTarget =
  | { kind: TranslationQueueKind; id: string }
  | { kind: 'session-episode'; id: string; episodeId: string };
