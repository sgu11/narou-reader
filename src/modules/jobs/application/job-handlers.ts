import { logger } from '@/lib/logger';
import { eq } from 'drizzle-orm';
import { getDb } from '@/lib/db/client';
import { episodes, novels } from '@/lib/db/schema';
import { translateTexts } from '@/lib/translate-cache';
import { loadConfirmedGlossaryTerms } from '@/modules/translation/application/load-translation-context';
import {
  fetchPendingEpisodes,
  reingestNovelByChecksum,
} from '@/modules/catalog/application/ingest-episodes';
import { autoSyncSubscribedNovels } from '@/modules/catalog/application/auto-sync';
import { pruneOldRecords } from './maintenance';
import { refreshSubscribedNovelMetadata } from '@/modules/catalog/application/refresh-metadata';
import { bootstrapGlossary } from '@/modules/translation/application/bootstrap-glossary';
import { publishNovelEvent } from '@/modules/events/application/publish-event';
import {
  extractGlossaryTerms,
  type ExtractGlossaryPayload,
} from '@/modules/translation/application/extract-glossary';
import {
  findActiveGlossarySessionDeferral,
  GlossarySessionActiveError,
} from '@/modules/translation/application/glossary-session-guard';
import {
  regenerateGlossary,
  type RegenerateGlossaryPayload,
} from '@/modules/translation/application/regenerate-glossary';
import { generateGlossary } from '@/modules/translation/application/generate-glossary';
import { runNovelGlossaryRepairJob } from '@/modules/translation/application/glossary-repair-jobs';
import { runSemanticAuditJob } from '@/modules/translation/application/semantic-audit-jobs';
import { runGlossarySpellingReviewJob } from '@/modules/translation/application/glossary-spelling-jobs';
import {
  refreshGlossary,
  type GlossaryRefreshPayload,
} from '@/modules/translation/application/refresh-glossary';
import {
  getActiveTranslationLeaseRetryDelay,
  requestTranslation,
  processQueuedTranslation,
  type TranslationJobPayload,
} from '@/modules/translation/application/request-translation';
import {
  advanceSession,
  generateSessionSummary,
  type SessionAdvancePayload,
  type SessionSummaryPayload,
} from '@/modules/translation/application/translation-sessions';
import { getJobQueue, type JobExecutionContext } from './job-queue';
import { withNovelWork } from './novel-work-transaction';
import { JobDeferredError } from '../domain/job-deferred-error';
import type { JobRunResult } from './job-runs';
import type { JobKind } from '../domain/job-kind';

export interface IngestAllJobPayload {
  novelId: string;
  limit: number;
  discovered: number;
  ownerUserId: string;
  reconcile?: boolean;
  episodeIds?: string[];
}

export interface BulkTranslateAllJobPayload {
  novelId: string;
  episodeIds: string[];
  ownerUserId: string;
}

export interface MetadataRefreshPayload {
  triggeredBy: 'schedule' | 'manual';
  ownerUserId: string;
}

export interface AutoSyncPayload {
  triggeredBy: 'schedule' | 'manual';
  ownerUserId: string;
}

export interface MaintenancePrunePayload {
  triggeredBy: 'schedule' | 'manual';
  ownerUserId: string;
}

export interface TranslateTitlesPayload {
  novelId: string;
  ownerUserId: string;
}

export interface GlossaryGeneratePayload {
  novelId: string;
  ownerUserId: string;
  modelName?: string;
}

export interface GlossaryBootstrapPayload {
  novelId: string;
  ownerUserId: string;
  modelName?: string;
  sampleSize?: number;
}

const jobHandlers: {
  [K in JobKind]: (
    payload: unknown,
    context: JobExecutionContext<unknown>
  ) => Promise<JobRunResult | void>;
} = {
  'catalog.auto-sync': handleAutoSync as (
    payload: unknown,
    context: JobExecutionContext<unknown>
  ) => Promise<JobRunResult | void>,
  'catalog.ingest-all': handleIngestAll as (
    payload: unknown,
    context: JobExecutionContext<unknown>
  ) => Promise<JobRunResult | void>,
  'catalog.metadata-refresh': handleMetadataRefresh as (
    payload: unknown,
    context: JobExecutionContext<unknown>
  ) => Promise<JobRunResult | void>,
  'catalog.translate-titles': handleTranslateTitles as (
    payload: unknown,
    context: JobExecutionContext<unknown>
  ) => Promise<JobRunResult | void>,
  'glossary.generate': handleGlossaryGenerate as (
    payload: unknown,
    context: JobExecutionContext<unknown>
  ) => Promise<JobRunResult | void>,
  'glossary.extract': handleGlossaryExtract as (
    payload: unknown,
    context: JobExecutionContext<unknown>
  ) => Promise<JobRunResult | void>,
  'glossary.refresh': handleGlossaryRefresh as (
    payload: unknown,
    context: JobExecutionContext<unknown>
  ) => Promise<JobRunResult | void>,
  'glossary.bootstrap': handleGlossaryBootstrap as (
    payload: unknown,
    context: JobExecutionContext<unknown>
  ) => Promise<JobRunResult | void>,
  'glossary.regenerate': handleGlossaryRegenerate as (
    payload: unknown,
    context: JobExecutionContext<unknown>
  ) => Promise<JobRunResult | void>,
  'glossary.spelling-review': runGlossarySpellingReviewJob as (
    payload: unknown,
    context: JobExecutionContext<unknown>
  ) => Promise<JobRunResult | void>,
  'maintenance.prune': handleMaintenancePrune as (
    payload: unknown,
    context: JobExecutionContext<unknown>
  ) => Promise<JobRunResult | void>,
  'translation.bulk-translate-all': handleBulkTranslateAll as (
    payload: unknown,
    context: JobExecutionContext<unknown>
  ) => Promise<JobRunResult | void>,
  'translation.episode': handleEpisodeTranslation as (
    payload: unknown,
    context: JobExecutionContext<unknown>
  ) => Promise<JobRunResult | void>,
  'translation.glossary-repair': runNovelGlossaryRepairJob as (
    payload: unknown,
    context: JobExecutionContext<unknown>
  ) => Promise<JobRunResult | void>,
  'translation.semantic-audit': runSemanticAuditJob as (
    payload: unknown,
    context: JobExecutionContext<unknown>
  ) => Promise<JobRunResult | void>,
  'translation.session-advance': handleSessionAdvance as (
    payload: unknown,
    context: JobExecutionContext<unknown>
  ) => Promise<JobRunResult | void>,
  'translation.session-summary': handleSessionSummary as (
    payload: unknown,
    context: JobExecutionContext<unknown>
  ) => Promise<JobRunResult | void>,
};

export function getJobHandler(kind: JobKind) {
  return jobHandlers[kind];
}

async function deferGlossaryWorkForActiveSession(novelId: string): Promise<void> {
  const deferral = await findActiveGlossarySessionDeferral(novelId);
  if (!deferral) return;
  throw new JobDeferredError(
    'Glossary work is waiting for the active translation session',
    deferral.delayMs,
    {
      stage: 'waiting-for-translation-session',
      sessionId: deferral.sessionId,
    }
  );
}

function asGlossarySessionDeferral(error: unknown, novelId: string): never {
  if (error instanceof GlossarySessionActiveError) {
    throw new JobDeferredError(
      'Glossary work is waiting for the active translation session',
      error.delayMs,
      {
        stage: 'waiting-for-translation-session',
        novelId,
        sessionId: error.sessionId,
      }
    );
  }
  throw error;
}

async function handleIngestAll(
  payload: IngestAllJobPayload,
  context: JobExecutionContext<IngestAllJobPayload>
) {
  await context.updateProgress({
    stage: payload.reconcile ? 'reconciling' : 'fetching',
    discovered: payload.discovered,
    processed: 0,
    total: 0,
    fetched: 0,
    failed: 0,
  });

  let result:
    | { fetched: number; failed: number; total: number }
    | {
        unchanged: number;
        updated: number;
        failed: number;
        total: number;
        skippedByMetadata?: boolean;
      };

  if (payload.reconcile) {
    const r = await reingestNovelByChecksum(
      payload.novelId,
      async (progress) => {
        await context.updateProgress({
          stage: 'reconciling',
          discovered: payload.discovered,
          ...progress,
        });
        await context.guard.assertLease();
        await publishNovelEvent(payload.novelId, {
          type: 'novel.episodes.changed',
          novelId: payload.novelId,
          reason: 'ingest.progress',
          at: new Date().toISOString(),
        });
      },
      context.guard
    );
    result = r;
  } else {
    result = await fetchPendingEpisodes(
      payload.novelId,
      payload.limit,
      async (progress) => {
        await context.updateProgress({
          stage: 'fetching',
          discovered: payload.discovered,
          ...progress,
        });
        await context.guard.assertLease();
        await publishNovelEvent(payload.novelId, {
          type: 'novel.episodes.changed',
          novelId: payload.novelId,
          reason: 'ingest.progress',
          at: new Date().toISOString(),
        });
      },
      context.guard,
      payload.episodeIds
    );
  }

  await context.guard.assertLease();
  await publishNovelEvent(payload.novelId, {
    type: 'novel.episodes.changed',
    novelId: payload.novelId,
    reason: 'ingest.completed',
    at: new Date().toISOString(),
  });

  try {
    await context.guard.assertLease();
    await withNovelWork(
      payload.novelId,
      (admission) =>
        getJobQueue().enqueue<TranslateTitlesPayload>(
          'catalog.translate-titles',
          { novelId: payload.novelId, ownerUserId: payload.ownerUserId },
          { entityType: 'novel', entityId: payload.novelId, admission }
        ),
      context.guard
    );
  } catch (err) {
    await context.guard.assertLease();
    logger.warn('Failed to enqueue translate-titles job', {
      novelId: payload.novelId,
      err: err instanceof Error ? err.message : String(err),
    });
  }

  return {
    stage: 'completed',
    discovered: payload.discovered,
    ...result,
  };
}

async function handleTranslateTitles(
  payload: TranslateTitlesPayload,
  context: JobExecutionContext<TranslateTitlesPayload>
) {
  await context.updateProgress({ stage: 'translating', processed: 0, total: 0 });

  const db = getDb();
  const [episodeRows, [novel], confirmedTerms] = await Promise.all([
    db
      .select({ titleJa: episodes.titleJa })
      .from(episodes)
      .where(eq(episodes.novelId, payload.novelId)),
    db
      .select({ titleJa: novels.titleJa })
      .from(novels)
      .where(eq(novels.id, payload.novelId))
      .limit(1),
    loadConfirmedGlossaryTerms(payload.novelId),
  ]);
  const titles = episodeRows
    .map((r) => r.titleJa)
    .filter((t): t is string => t != null && t.trim() !== '');

  if (titles.length === 0) {
    return { stage: 'completed', processed: 0, total: 0 };
  }

  await context.guard.assertLease();
  await translateTexts(titles, context.guard, {
    novelId: payload.novelId,
    novelTitleJa: novel?.titleJa ?? null,
    confirmedTerms,
  });

  return {
    stage: 'completed',
    processed: titles.length,
    total: titles.length,
  };
}

async function handleBulkTranslateAll(
  payload: BulkTranslateAllJobPayload,
  context: JobExecutionContext<BulkTranslateAllJobPayload>
) {
  let queued = 0;
  let failed = 0;
  const total = payload.episodeIds.length;

  await context.updateProgress({
    stage: 'queueing',
    processed: 0,
    total,
    queued,
    failed,
  });

  const progressStep = Math.max(1, Math.floor(total / 100));
  let lastProgressAt = 0;

  for (const [index, episodeId] of payload.episodeIds.entries()) {
    try {
      await context.guard.assertLease();
      await requestTranslation(episodeId, undefined, payload.ownerUserId, undefined, context.guard);
      queued++;
    } catch {
      await context.guard.assertLease();
      failed++;
    }

    const processed = index + 1;
    const now = Date.now();
    const shouldUpdate =
      processed === total || processed % progressStep === 0 || now - lastProgressAt >= 500;

    if (shouldUpdate) {
      lastProgressAt = now;
      await context.updateProgress({
        stage: 'queueing',
        processed,
        total,
        queued,
        failed,
        currentEpisodeId: episodeId,
      });
    }
  }

  return {
    stage: 'completed',
    processed: total,
    total,
    queued,
    failed,
  };
}

async function handleEpisodeTranslation(
  payload: TranslationJobPayload,
  context: JobExecutionContext<TranslationJobPayload>
) {
  await context.updateProgress({
    stage: 'processing',
    processed: 0,
    total: 1,
  });

  const outcome = await processQueuedTranslation(payload, context.guard);
  if (outcome === 'retry') {
    throw new Error('Translation lease was recovered; retrying with a fresh claim');
  }
  if (outcome === 'not-owned') {
    const delayMs = await getActiveTranslationLeaseRetryDelay(payload.translationId);
    if (delayMs != null) {
      throw new JobDeferredError(
        'Translation remains owned by another worker; waiting for its domain lease',
        delayMs,
        { stage: 'waiting-for-translation-lease', processed: 0, total: 1 }
      );
    }
  }

  return {
    stage: 'completed',
    processed: 1,
    total: 1,
  };
}

async function handleGlossaryExtract(
  payload: ExtractGlossaryPayload,
  context: JobExecutionContext<ExtractGlossaryPayload>
) {
  await context.updateProgress({
    stage: 'extracting',
    processed: 0,
    total: 1,
  });

  await deferGlossaryWorkForActiveSession(payload.novelId);
  let result: { imported: number; skipped: number };
  try {
    result = await extractGlossaryTerms(payload, context.guard);
  } catch (error) {
    throw asGlossarySessionDeferral(error, payload.novelId);
  }

  return {
    stage: 'completed',
    ...result,
  };
}

async function handleGlossaryRefresh(
  payload: GlossaryRefreshPayload,
  context: JobExecutionContext<GlossaryRefreshPayload>
) {
  await deferGlossaryWorkForActiveSession(payload.novelId);
  let result: Awaited<ReturnType<typeof refreshGlossary>>;
  try {
    result = await refreshGlossary(
      payload,
      async (p) => {
        await context.updateProgress({ ...p });
      },
      context.guard
    );
  } catch (error) {
    throw asGlossarySessionDeferral(error, payload.novelId);
  }

  return {
    stage: 'completed',
    ...result,
  };
}

async function handleGlossaryBootstrap(
  payload: GlossaryBootstrapPayload,
  context: JobExecutionContext<GlossaryBootstrapPayload>
) {
  await context.updateProgress({
    stage: 'bootstrapping',
    processed: 0,
    total: 1,
  });

  await deferGlossaryWorkForActiveSession(payload.novelId);
  let result: Awaited<ReturnType<typeof bootstrapGlossary>>;
  try {
    result = await bootstrapGlossary(
      payload.novelId,
      payload.modelName,
      payload.sampleSize,
      context.guard
    );
  } catch (error) {
    throw asGlossarySessionDeferral(error, payload.novelId);
  }

  return {
    stage: 'completed',
    processed: 1,
    total: 1,
    modelName: result.modelName,
    episodeCount: result.episodeCount,
    candidateCount: result.candidateCount,
    entriesImported: result.entriesImported,
    entriesSkipped: result.entriesSkipped,
  };
}

async function handleGlossaryRegenerate(
  payload: RegenerateGlossaryPayload,
  context: JobExecutionContext<RegenerateGlossaryPayload>
) {
  await deferGlossaryWorkForActiveSession(payload.novelId);
  try {
    const result = await regenerateGlossary(
      payload,
      context.job.id,
      (progress) => context.updateProgress({ stage: 'regenerating', ...progress }),
      context.guard
    );
    return { stage: 'completed', ...result };
  } catch (error) {
    throw asGlossarySessionDeferral(error, payload.novelId);
  }
}

async function handleGlossaryGenerate(
  payload: GlossaryGeneratePayload,
  context: JobExecutionContext<GlossaryGeneratePayload>
) {
  await context.updateProgress({
    stage: 'generating',
    processed: 0,
    total: 1,
  });

  await deferGlossaryWorkForActiveSession(payload.novelId);
  let result: Awaited<ReturnType<typeof generateGlossary>>;
  try {
    result = await generateGlossary(payload.novelId, payload.modelName, undefined, context.guard);
  } catch (error) {
    throw asGlossarySessionDeferral(error, payload.novelId);
  }

  return {
    stage: 'completed',
    processed: 1,
    total: 1,
    glossary: result.glossary,
    modelName: result.modelName,
    episodeCount: result.episodeCount,
    entriesImported: result.entriesImported,
    entriesSkipped: result.entriesSkipped,
  };
}

async function handleMaintenancePrune(
  _payload: MaintenancePrunePayload,
  context: JobExecutionContext<MaintenancePrunePayload>
) {
  await context.updateProgress({ stage: 'pruning' });
  const result = await pruneOldRecords(context.guard);
  return { stage: 'completed', ...result };
}

async function handleAutoSync(
  payload: AutoSyncPayload,
  context: JobExecutionContext<AutoSyncPayload>
) {
  await context.updateProgress({
    stage: 'syncing',
    processed: 0,
    total: 0,
  });

  const result = await autoSyncSubscribedNovels(
    async (progress) => {
      await context.updateProgress(progress);
    },
    payload.ownerUserId,
    context.guard
  );

  return {
    stage: 'completed',
    ...result,
  };
}

async function handleMetadataRefresh(
  _payload: MetadataRefreshPayload,
  context: JobExecutionContext<MetadataRefreshPayload>
) {
  await context.updateProgress({ stage: 'refreshing', processed: 0, total: 0 });

  const result = await refreshSubscribedNovelMetadata(async (progress) => {
    await context.updateProgress(progress);
  }, context.guard);

  return {
    stage: 'completed',
    ...result,
  };
}

async function handleSessionAdvance(
  payload: SessionAdvancePayload,
  context: JobExecutionContext<SessionAdvancePayload>
) {
  await context.updateProgress({
    stage: 'advancing',
    currentIndex: payload.currentIndex,
    total: payload.episodeIds.length,
  });

  await advanceSession(payload, context.guard);

  return {
    stage: 'completed',
    currentIndex: payload.currentIndex,
    total: payload.episodeIds.length,
  };
}

async function handleSessionSummary(
  payload: SessionSummaryPayload,
  context: JobExecutionContext<SessionSummaryPayload>
) {
  await context.updateProgress({
    stage: 'summarizing',
    episodeNumber: payload.episodeNumber,
  });

  await generateSessionSummary(payload, context.guard);

  return {
    stage: 'completed',
    episodeNumber: payload.episodeNumber,
  };
}
