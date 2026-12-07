import { hasMatchingWarning } from '@/modules/translation/application/quality-warning-sql';
import { RESIDUE_WARNING_CODE } from '@/modules/translation/application/scan-novel-residue';
import { eq, sql } from 'drizzle-orm';
import { getDb } from '@/lib/db/client';
import { novels, episodes } from '@/lib/db/schema';
import { getPlannedEpisodeIds } from '@/modules/translation/application/planned-episodes';
import { hasTitleResidue } from '@/lib/title-residue';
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

export async function getNovelById(novelId: string): Promise<NovelResponse | null> {
  const db = getDb();

  const [row] = await db.select().from(novels).where(eq(novels.id, novelId)).limit(1);

  if (!row) return null;

  let titleKo = row.titleKo;
  let summaryKo = row.summaryKo;

  const textsToLookup: string[] = [];
  if (!titleKo) textsToLookup.push(row.titleJa);
  if (!summaryKo && row.summaryJa) textsToLookup.push(row.summaryJa);

  if (textsToLookup.length > 0) {
    const cache = await lookupCachedTranslations(textsToLookup);
    const cachedTitle = cache.get(row.titleJa);
    if (!titleKo && cachedTitle && !hasTitleResidue(row.titleJa, cachedTitle))
      titleKo = cachedTitle;
    if (!summaryKo && row.summaryJa) summaryKo = cache.get(row.summaryJa) ?? null;

    const updates: Record<string, unknown> = {};
    if (titleKo && !row.titleKo) updates.titleKo = titleKo;
    if (summaryKo && !row.summaryKo) updates.summaryKo = summaryKo;
    if (Object.keys(updates).length > 0) {
      updates.updatedAt = new Date();
      db.update(novels)
        .set(updates)
        .where(eq(novels.id, row.id))
        .then(
          () => {},
          () => {}
        );
    }
  }

  const statusMap = await getNovelStatusOverviews([row.id]);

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
