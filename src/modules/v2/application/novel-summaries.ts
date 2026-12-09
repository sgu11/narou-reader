import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { getDb } from '@/lib/db/client';
import {
  episodes,
  novels,
  readingEvents,
  readingProgress,
  subscriptions,
  titleTranslationCache,
} from '@/lib/db/schema';
import { buildScopedTitleCacheKey } from '@/lib/translate-cache';
import { getNovelStatusOverviews } from '@/modules/catalog/application/get-novel-status-overviews';
import { lookupCachedSynopses } from '@/modules/catalog/application/novel-synopsis-cache';
import type { V2LibraryIndexItem } from '../api/schemas';
import { resolveSourceType } from './source-type';

const activeSubscription = eq(subscriptions.isActive, true);
const newEpisodeCount = sql<number>`greatest(0, coalesce(${novels.totalEpisodes}, 0) -
  coalesce(${subscriptions.lastCheckedEpisodeCount}, 0))`;

export async function getLibraryCounts() {
  const [counts] = await getDb()
    .select({
      libraryTotal: sql<number>`count(*)::int`,
      newEpisodesNovels: sql<number>`count(*) filter (where ${newEpisodeCount} > 0)::int`,
    })
    .from(subscriptions)
    .innerJoin(novels, eq(novels.id, subscriptions.novelId))
    .where(activeSubscription);

  return counts;
}

export async function getNovelSummaries(userId: string, novelId?: string) {
  const db = getDb();
  const readCounts = db
    .select({
      novelId: readingEvents.novelId,
      count: sql<number>`count(distinct ${readingEvents.episodeId})::int`.as('read_episode_count'),
    })
    .from(readingEvents)
    .where(
      and(
        eq(readingEvents.userId, userId),
        novelId ? eq(readingEvents.novelId, novelId) : undefined
      )
    )
    .groupBy(readingEvents.novelId)
    .as('read_counts');

  const rows = await db
    .select({
      novelId: novels.id,
      sourceSite: novels.sourceSite,
      sourceId: novels.sourceId,
      sourceUrl: novels.sourceUrl,
      titleJa: novels.titleJa,
      titleKo: novels.titleKo,
      authorName: novels.authorName,
      coverImageUrl: novels.coverImageUrl,
      synopsisKo: novels.summaryKo,
      synopsisJa: novels.summaryJa,
      isCompleted: novels.isCompleted,
      totalEpisodes: novels.totalEpisodes,
      readEpisodes: readCounts.count,
      newEpisodeCount,
      currentEpisodeId: episodes.id,
      currentEpisodeNumber: episodes.episodeNumber,
      currentEpisodeTitleJa: episodes.titleJa,
      currentFetchStatus: episodes.fetchStatus,
      currentLanguage: readingProgress.currentLanguage,
      progressPercent: readingProgress.progressPercent,
      lastReadAt: readingProgress.lastReadAt,
      continueHiddenAt: readingProgress.continueHiddenAt,
      subscribedAt: subscriptions.subscribedAt,
      isSubscribed: subscriptions.isActive,
      createdAt: novels.createdAt,
      updatedAt: novels.updatedAt,
    })
    .from(novels)
    .leftJoin(subscriptions, eq(subscriptions.novelId, novels.id))
    .leftJoin(
      readingProgress,
      and(eq(readingProgress.novelId, novels.id), eq(readingProgress.userId, userId))
    )
    .leftJoin(
      episodes,
      and(eq(episodes.id, readingProgress.currentEpisodeId), eq(episodes.novelId, novels.id))
    )
    .leftJoin(readCounts, eq(readCounts.novelId, novels.id))
    .where(novelId ? eq(novels.id, novelId) : activeSubscription)
    .orderBy(
      desc(
        sql`coalesce(${readingProgress.lastReadAt}, ${subscriptions.subscribedAt}, ${novels.createdAt})`
      ),
      asc(novels.id)
    );

  const titleKeys = new Set<string>();
  for (const row of rows) {
    if (row.currentEpisodeTitleJa?.trim()) {
      titleKeys.add(row.currentEpisodeTitleJa);
      titleKeys.add(buildScopedTitleCacheKey(row.novelId, row.currentEpisodeTitleJa));
    }
  }

  const [statusByNovel, cachedTitles, cachedSynopses] = await Promise.all([
    getNovelStatusOverviews(rows.map((row) => row.novelId)),
    titleKeys.size
      ? db
          .select({ key: titleTranslationCache.titleJa, titleKo: titleTranslationCache.titleKo })
          .from(titleTranslationCache)
          .where(inArray(titleTranslationCache.titleJa, [...titleKeys]))
      : [],
    lookupCachedSynopses(
      rows.flatMap(({ synopsisJa, synopsisKo }) =>
        synopsisJa && !synopsisKo?.trim() ? [synopsisJa] : []
      )
    ),
  ]);
  const titleByKey = new Map(cachedTitles.map((row) => [row.key, row.titleKo]));

  return rows.map((row) => {
    const status = statusByNovel[row.novelId];
    const currentEpisodeTitleJa = row.currentEpisodeTitleJa;
    const item: V2LibraryIndexItem = {
      novelId: row.novelId,
      sourceType: resolveSourceType(row.sourceSite, row.sourceId, row.sourceUrl),
      sourceId: row.sourceId,
      titleJa: row.titleJa,
      titleKo: row.titleKo,
      authorName: row.authorName,
      coverImageUrl: row.coverImageUrl,
      synopsisKo: row.synopsisKo?.trim()
        ? row.synopsisKo
        : (cachedSynopses.get(row.synopsisJa ?? '') ?? null),
      synopsisJa: row.synopsisJa,
      isCompleted: row.isCompleted ?? false,
      totalEpisodes: row.totalEpisodes ?? status?.fetchedEpisodes ?? 0,
      fetchedEpisodes: status?.fetchedEpisodes ?? 0,
      translatedEpisodes: status?.translatedEpisodes ?? 0,
      readEpisodes: row.readEpisodes ?? 0,
      hasNewEpisodes: row.newEpisodeCount > 0,
      newEpisodeCount: row.newEpisodeCount,
      activeTranslationCount: status?.activeTranslations ?? 0,
      currentEpisodeId: row.currentEpisodeId,
      currentEpisodeNumber: row.currentEpisodeNumber,
      currentEpisodeTitleJa,
      currentEpisodeTitleKo: currentEpisodeTitleJa
        ? (titleByKey.get(buildScopedTitleCacheKey(row.novelId, currentEpisodeTitleJa)) ??
          titleByKey.get(currentEpisodeTitleJa) ??
          null)
        : null,
      currentLanguage: row.currentLanguage,
      progressPercent:
        row.progressPercent === null ? null : Math.max(0, Math.min(100, row.progressPercent)),
      lastReadAt: row.lastReadAt?.toISOString() ?? null,
      subscribedAt: (row.subscribedAt ?? row.createdAt).toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };

    return {
      item,
      sourceUrl: row.sourceUrl,
      isSubscribed: row.isSubscribed === true,
      translatedByModel: status?.translatedByModel ?? [],
      canContinue: row.currentFetchStatus === 'fetched' && row.continueHiddenAt === null,
    };
  });
}
