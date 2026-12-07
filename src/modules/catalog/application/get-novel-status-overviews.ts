import { inArray, sql } from 'drizzle-orm';
import { getDb } from '@/lib/db/client';
import { episodes } from '@/lib/db/schema';
import type { NovelStatusOverview } from '../api/status-overview-schema';

export function createEmptyNovelStatusOverview(): NovelStatusOverview {
  return {
    fetchedEpisodes: 0,
    translatedEpisodes: 0,
    activeTranslations: 0,
    orphanedEpisodes: 0,
    translatedByModel: [],
  };
}

export async function getNovelStatusOverviews(
  novelIds: string[]
): Promise<Record<string, NovelStatusOverview>> {
  const uniqueNovelIds = [...new Set(novelIds)];

  if (uniqueNovelIds.length === 0) {
    return {};
  }

  const db = getDb();
  const statusMap: Record<string, NovelStatusOverview> = Object.fromEntries(
    uniqueNovelIds.map((novelId) => [novelId, createEmptyNovelStatusOverview()])
  );

  interface TranslationAggRow {
    [key: string]: unknown;
    novel_id: string;
    model_name: string | null;
    is_total: number;
    translated_episodes: number;
    active_count: number;
  }

  const [fetchRows, aggRows] = await Promise.all([
    db
      .select({
        novelId: episodes.novelId,
        fetchedEpisodes: sql<number>`count(*) filter (where ${episodes.fetchStatus} = 'fetched')`,
        orphanedEpisodes: sql<number>`count(*) filter (where ${episodes.orphanedAt} is not null)`,
      })
      .from(episodes)
      .where(inArray(episodes.novelId, uniqueNovelIds))
      .groupBy(episodes.novelId),
    db.execute<TranslationAggRow>(sql`
      SELECT
        e.novel_id,
        t.model_name,
        GROUPING(t.model_name)::int AS is_total,
        count(DISTINCT t.episode_id) FILTER (WHERE t.status = 'available')::int AS translated_episodes,
        count(*) FILTER (WHERE t.status IN ('queued', 'processing'))::int AS active_count
      FROM translations t
      JOIN episodes e ON e.id = t.episode_id
      WHERE e.novel_id = ANY(${`{${uniqueNovelIds.join(',')}}`}::uuid[])
        AND t.target_language = 'ko'
        AND t.status IN ('available', 'queued', 'processing')
      GROUP BY GROUPING SETS ((e.novel_id), (e.novel_id, t.model_name))
    `),
  ]);

  for (const row of fetchRows) {
    statusMap[row.novelId] = {
      ...statusMap[row.novelId],
      fetchedEpisodes: Number(row.fetchedEpisodes ?? 0),
      orphanedEpisodes: Number(row.orphanedEpisodes ?? 0),
    };
  }

  for (const row of aggRows) {
    const entry = statusMap[row.novel_id];
    if (!entry) continue;

    if (row.is_total === 1) {
      entry.translatedEpisodes = Number(row.translated_episodes ?? 0);
      entry.activeTranslations = Number(row.active_count ?? 0);
    } else if (Number(row.translated_episodes ?? 0) > 0) {
      entry.translatedByModel.push({
        modelName: row.model_name ?? 'unknown',
        translatedEpisodes: Number(row.translated_episodes ?? 0),
      });
    }
  }

  for (const novelId of Object.keys(statusMap)) {
    statusMap[novelId].translatedByModel.sort((left, right) => {
      if (right.translatedEpisodes !== left.translatedEpisodes) {
        return right.translatedEpisodes - left.translatedEpisodes;
      }

      return left.modelName.localeCompare(right.modelName);
    });
  }

  return statusMap;
}
