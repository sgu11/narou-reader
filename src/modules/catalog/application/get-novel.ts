import { hasMatchingWarning } from '@/modules/translation/application/quality-warning-sql';
import { RESIDUE_WARNING_CODE } from '@/modules/translation/application/scan-novel-residue';
import { and, eq, sql } from 'drizzle-orm';
import { getDb } from '@/lib/db/client';
import { novels, episodes } from '@/lib/db/schema';
import { getPlannedEpisodeIds } from '@/modules/translation/application/planned-episodes';
import { lookupCachedTranslations } from '@/lib/translate-cache';
import type { NovelResponse, EpisodeListItem } from '../api/schemas';
import {
  episodeWorkStatus,
  getEpisodeListTranslations,
  getParagraphShortfall,
} from '../infra/episode-list-translations';
import {
  createEmptyNovelStatusOverview,
  getNovelStatusOverviews,
} from './get-novel-status-overviews';
import { lookupCachedSynopses } from './novel-synopsis-cache';

export async function getNovelById(novelId: string): Promise<NovelResponse | null> {
  const db = getDb();

  const [row] = await db.select().from(novels).where(eq(novels.id, novelId)).limit(1);

  if (!row) return null;

  const [cachedTitles, cachedSynopses, statusMap] = await Promise.all([
    row.titleKo ? null : lookupCachedTranslations([row.titleJa], { cleanTitlesOnly: true }),
    row.summaryJa && !row.summaryKo?.trim() ? lookupCachedSynopses([row.summaryJa]) : null,
    getNovelStatusOverviews([row.id]),
  ]);
  const cachedTitle = cachedTitles?.get(row.titleJa);
  const cachedSynopsis = cachedSynopses?.get(row.summaryJa ?? '');
  const titleKo = row.titleKo || cachedTitle || null;
  const summaryKo = row.summaryKo?.trim() ? row.summaryKo : (cachedSynopsis ?? null);

  if (cachedTitle || cachedSynopsis) {
    void db
      .update(novels)
      .set({ titleKo: cachedTitle, summaryKo: cachedSynopsis, updatedAt: new Date() })
      .where(
        and(
          eq(novels.id, row.id),
          cachedTitle
            ? sql`${novels.titleJa} = ${row.titleJa} and ${novels.titleKo} is not distinct from ${row.titleKo}`
            : undefined,
          cachedSynopsis
            ? sql`${novels.summaryJa} = ${row.summaryJa} and ${novels.summaryKo} is not distinct from ${row.summaryKo}`
            : undefined
        )
      )
      .catch(() => {});
  }

  return {
    id: row.id,
    sourceSite: row.sourceSite,
    sourceId: row.sourceId,
    sourceUrl: row.sourceUrl,
    titleJa: row.titleJa,
    titleKo,
    titleNormalized: row.titleNormalized,
    authorName: row.authorName,
    summaryJa: row.summaryJa,
    summaryKo,
    coverImageUrl: row.coverImageUrl ?? null,
    isCompleted: row.isCompleted,
    totalEpisodes: row.totalEpisodes,
    lastSourceSyncAt: row.lastSourceSyncAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    statusOverview: statusMap[row.id] ?? createEmptyNovelStatusOverview(),
  };
}

export async function getEpisodesByNovelId(
  novelId: string
): Promise<{ episodes: EpisodeListItem[]; totalCount: number }> {
  const db = getDb();

  const { recent, available, paragraphCounts } = getEpisodeListTranslations(db);

  const rows = await db
    .select({
      id: episodes.id,
      episodeNumber: episodes.episodeNumber,
      titleJa: episodes.titleJa,
      fetchStatus: episodes.fetchStatus,
      publishedAt: episodes.publishedAt,
      latestTranslationStatus: recent.status,
      latestTranslationModel: recent.modelName,
      latestTranslationId: available.id,
      orphaned: sql<boolean>`${episodes.orphanedAt} is not null`,
      hasResidueWarning: sql<boolean>`${hasMatchingWarning(available.qualityWarnings, { code: RESIDUE_WARNING_CODE, actionable: true })}`,
      availableTranslationStatus: available.status,
      availableTranslationModel: available.modelName,
      ...paragraphCounts,
    })
    .from(episodes)
    .leftJoinLateral(recent, sql`true`)
    .leftJoinLateral(available, sql`true`)
    .where(eq(episodes.novelId, novelId))
    .orderBy(episodes.episodeNumber);

  const titlesToLookup = rows
    .map((r) => r.titleJa)
    .filter((t): t is string => t != null && t.trim() !== '');
  const titleCache =
    titlesToLookup.length > 0
      ? await lookupCachedTranslations(titlesToLookup, { novelId })
      : new Map<string, string>();

  const planned = await getPlannedEpisodeIds(db, novelId);
  const items: EpisodeListItem[] = rows.map((row) => {
    const hasAvailableTranslation = row.availableTranslationStatus === 'available';
    return {
      id: row.id,
      episodeNumber: row.episodeNumber,
      titleJa: row.titleJa,
      titleKo: row.titleJa ? (titleCache.get(row.titleJa) ?? null) : null,
      fetchStatus: row.fetchStatus,
      hasTranslation: hasAvailableTranslation,
      translationStatus: (hasAvailableTranslation
        ? row.availableTranslationStatus
        : row.latestTranslationStatus) as EpisodeListItem['translationStatus'],
      translationWorkStatus: episodeWorkStatus(row.latestTranslationStatus, planned.has(row.id)),
      translationModel: hasAvailableTranslation
        ? (row.availableTranslationModel ?? null)
        : (row.latestTranslationModel ?? null),
      latestTranslationId: row.latestTranslationId,
      paragraphShortfall: getParagraphShortfall(row),
      hasResidueWarning: row.hasResidueWarning,
      orphaned: row.orphaned,
      publishedAt: row.publishedAt?.toISOString() ?? null,
    };
  });

  return { episodes: items, totalCount: items.length };
}
