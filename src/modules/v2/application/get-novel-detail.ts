import { asc, eq, sql } from 'drizzle-orm';
import { getDb } from '@/lib/db/client';
import { episodes, novelGlossaries } from '@/lib/db/schema';
import { lookupCachedTranslations } from '@/lib/translate-cache';
import { getEpisodeListTranslations } from '@/modules/catalog/infra/episode-list-translations';
import { resolveUserId } from '@/modules/identity/application/resolve-user-context';
import {
  hasMatchingWarning,
  warningArray,
} from '@/modules/translation/application/quality-warning-sql';
import { RESIDUE_WARNING_CODE } from '@/modules/translation/application/quality-validation';
import { getActiveNovelSessionSummary } from '@/modules/translation/application/translation-queue';
import type { V2NovelDetailResponse } from '../api/schemas';
import { getNovelGlossary } from './get-novel-glossary';
import { getNovelSummaries } from './novel-summaries';

async function getEpisodeRows(novelId: string): Promise<V2NovelDetailResponse['episodes']> {
  const db = getDb();
  const { recent, available } = getEpisodeListTranslations(db);
  const rows = await db
    .select({
      id: episodes.id,
      episodeNumber: episodes.episodeNumber,
      titleJa: episodes.titleJa,
      fetchStatus: episodes.fetchStatus,
      latestStatus: recent.status,
      latestModel: recent.modelName,
      availableModel: available.modelName,
      availableId: available.id,
      hasWarnings: sql<boolean>`jsonb_array_length(${warningArray(available.qualityWarnings)}) > 0`,
      hasResidueWarning: sql<boolean>`${hasMatchingWarning(available.qualityWarnings, { code: RESIDUE_WARNING_CODE })}`,
    })
    .from(episodes)
    .leftJoinLateral(recent, sql`true`)
    .leftJoinLateral(available, sql`true`)
    .where(eq(episodes.novelId, novelId))
    .orderBy(asc(episodes.episodeNumber), asc(episodes.id));

  const titles = rows.flatMap(({ titleJa }) => (titleJa ? [titleJa] : []));
  const cache = await lookupCachedTranslations(titles, { novelId });
  return rows.map((row) => ({
    id: row.id,
    episodeNumber: row.episodeNumber,
    titleJa: row.titleJa,
    titleKo: row.titleJa ? (cache.get(row.titleJa) ?? null) : null,
    fetchStatus: row.fetchStatus,
    translationStatus: row.availableId ? 'available' : (row.latestStatus ?? 'none'),
    translationModel: row.availableId
      ? row.availableModel
      : row.latestStatus
        ? row.latestModel
        : null,
    hasWarnings: row.hasWarnings,
    hasResidueWarning: Boolean(row.hasResidueWarning),
  }));
}

export async function getNovelDetail(novelId: string): Promise<V2NovelDetailResponse | null> {
  const [summary] = await getNovelSummaries(await resolveUserId(), novelId);
  if (!summary) return null;

  const db = getDb();
  const [episodeRows, glossary, [guide], session] = await Promise.all([
    getEpisodeRows(novelId),
    getNovelGlossary(novelId, true),
    db
      .select({ styleGuide: novelGlossaries.glossary })
      .from(novelGlossaries)
      .where(eq(novelGlossaries.novelId, novelId))
      .limit(1),
    getActiveNovelSessionSummary(novelId),
  ]);

  const residueWarningCount = episodeRows.filter((row) => row.hasResidueWarning).length;

  return {
    novel: {
      ...summary.item,
      sourceUrl: summary.sourceUrl,
      isSubscribed: summary.isSubscribed,
      styleGuide: guide?.styleGuide ?? null,
    },
    episodes: episodeRows,
    translatedByModel: summary.translatedByModel,
    residueWarningCount,
    glossary,
    activeSession: session
      ? {
          id: session.id,
          status: session.status,
          doneCount: session.completedEpisodes,
          totalCount: session.totalEpisodes,
          failedCount: session.failedEpisodes,
          modelName: session.modelName,
        }
      : null,
  };
}
