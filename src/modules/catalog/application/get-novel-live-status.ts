import { hasMatchingWarning } from '@/modules/translation/application/quality-warning-sql';
import { RESIDUE_WARNING_CODE } from '@/modules/translation/application/scan-novel-residue';
import { eq, sql } from 'drizzle-orm';
import { getPlannedEpisodeIds } from '@/modules/translation/application/planned-episodes';
import { alias } from 'drizzle-orm/pg-core';
import { getDb } from '@/lib/db/client';
import { episodes, titleTranslationCache } from '@/lib/db/schema';
import { buildScopedTitleCacheKey } from '@/lib/translate-cache';
import { getLatestNovelJobForUser } from '@/modules/jobs/application/job-runs';
import { getActiveNovelSessionSummary } from '@/modules/translation/application/translation-queue';
import type { EpisodeListItem } from '../api/schemas';
import {
  episodeWorkStatus,
  getEpisodeListTranslations,
  getParagraphShortfall,
} from '../infra/episode-list-translations';
import {
  createEmptyNovelStatusOverview,
  getNovelStatusOverviews,
} from './get-novel-status-overviews';
import { estimateLiveTranslationProgress } from './estimate-live-translation-progress';

export interface NovelLiveEpisode extends EpisodeListItem {
  translationWorkStatus: 'queued' | 'processing' | 'failed' | null;
  translationProgressPercent: number | null;
}

type TranslationStateStatus = NovelLiveEpisode['translationStatus'];

interface EpisodeListTranslationStateInput {
  availableStatus: TranslationStateStatus;
  availableModelName: string | null;
  availableProcessingStartedAt: Date | null;
  recentStatus: TranslationStateStatus;
  recentModelName: string | null;
  recentProcessingStartedAt: Date | null;
}

export function chooseEpisodeListTranslationState({
  availableStatus,
  availableModelName,
  availableProcessingStartedAt,
  recentStatus,
  recentModelName,
  recentProcessingStartedAt,
}: EpisodeListTranslationStateInput) {
  if (availableStatus === 'available') {
    return {
      status: availableStatus,
      modelName: availableModelName,
      processingStartedAt: availableProcessingStartedAt,
    };
  }

  return {
    status: recentStatus,
    modelName: recentModelName,
    processingStartedAt: recentProcessingStartedAt,
  };
}

export async function getNovelLiveStatus(novelId: string, userId: string) {
  const db = getDb();

  const { recent, available, paragraphCounts } = getEpisodeListTranslations(db);
  const scopedTitleCache = alias(titleTranslationCache, 'scoped_title_cache');
  const titlePrefix = buildScopedTitleCacheKey(novelId, '');

  const rows = await db
    .select({
      id: episodes.id,
      episodeNumber: episodes.episodeNumber,
      titleJa: episodes.titleJa,
      titleKo: sql<
        string | null
      >`coalesce(${scopedTitleCache.titleKo}, ${titleTranslationCache.titleKo})`,
      normalizedTextChars: sql<number | null>`char_length(${episodes.normalizedTextJa})`,
      fetchStatus: episodes.fetchStatus,
      publishedAt: episodes.publishedAt,
      recentTranslationStatus: recent.status,
      recentTranslationModel: recent.modelName,
      recentProcessingStartedAt: recent.processingStartedAt,
      latestTranslationId: available.id,
      orphaned: sql<boolean>`${episodes.orphanedAt} is not null`,
      hasResidueWarning: sql<boolean>`${hasMatchingWarning(available.qualityWarnings, { code: RESIDUE_WARNING_CODE, actionable: true })}`,
      availableTranslationStatus: available.status,
      availableTranslationModel: available.modelName,
      availableProcessingStartedAt: available.processingStartedAt,
      ...paragraphCounts,
    })
    .from(episodes)
    .leftJoin(titleTranslationCache, eq(episodes.titleJa, titleTranslationCache.titleJa))
    .leftJoin(
      scopedTitleCache,
      eq(scopedTitleCache.titleJa, sql`${titlePrefix} || ${episodes.titleJa}`)
    )
    .leftJoinLateral(recent, sql`true`)
    .leftJoinLateral(available, sql`true`)
    .where(eq(episodes.novelId, novelId))
    .orderBy(episodes.episodeNumber);

  const [planned, statusMap, job, activeSession] = await Promise.all([
    getPlannedEpisodeIds(db, novelId),
    getNovelStatusOverviews([novelId]),
    getLatestNovelJobForUser({
      novelId,
      userId,
      includeSystemOwner: true,
    }),
    getActiveNovelSessionSummary(novelId),
  ]);

  const translationStates = rows.map((row) =>
    chooseEpisodeListTranslationState({
      availableStatus: row.availableTranslationStatus as TranslationStateStatus,
      availableModelName: row.availableTranslationModel ?? null,
      availableProcessingStartedAt: row.availableProcessingStartedAt ?? null,
      recentStatus: row.recentTranslationStatus as TranslationStateStatus,
      recentModelName: row.recentTranslationModel ?? null,
      recentProcessingStartedAt: row.recentProcessingStartedAt ?? null,
    })
  );

  const progressEstimates = await estimateLiveTranslationProgress(
    rows.map((row) => ({
      modelName: row.recentTranslationModel ?? '',
      sourceChars: row.normalizedTextChars,
      processingStartedAt:
        row.recentTranslationStatus === 'processing' ? row.recentProcessingStartedAt : null,
    }))
  );

  const episodeItems: NovelLiveEpisode[] = rows.map((row, i) => {
    const translationState = translationStates[i];

    return {
      id: row.id,
      episodeNumber: row.episodeNumber,
      titleJa: row.titleJa,
      titleKo: row.titleKo ?? null,
      fetchStatus: row.fetchStatus,
      hasTranslation: translationState.status === 'available',
      translationStatus: translationState.status,
      translationWorkStatus: episodeWorkStatus(row.recentTranslationStatus, planned.has(row.id)),
      translationModel: translationState.modelName,
      translationProgressPercent: progressEstimates[i]?.progressPercent ?? null,
      latestTranslationId: row.latestTranslationId,
      paragraphShortfall: getParagraphShortfall(row),
      hasResidueWarning: row.hasResidueWarning,
      orphaned: row.orphaned,
      publishedAt: row.publishedAt?.toISOString() ?? null,
    };
  });

  return {
    job: job
      ? {
          id: job.id,
          jobType: job.jobType,
          status: job.status,
          result: job.resultJson,
        }
      : null,
    activeSession,
    episodes: episodeItems,
    totalCount: episodeItems.length,
    statusOverview: statusMap[novelId] ?? createEmptyNovelStatusOverview(),
  };
}
