import { and, asc, eq, sql } from 'drizzle-orm';
import type { Database, DatabaseTransaction } from '@/lib/db/client';
import { episodes } from '@/lib/db/schema';
import { activeTranslationWork } from './active-translation-sql';

export function listUntranslatedEpisodes(
  db: Database | DatabaseTransaction,
  novelId: string,
  limit?: number
) {
  const query = db
    .select({ id: episodes.id, episodeNumber: episodes.episodeNumber })
    .from(episodes)
    .where(
      and(
        eq(episodes.novelId, novelId),
        eq(episodes.fetchStatus, 'fetched'),
        sql`NOT EXISTS (
      SELECT 1 FROM translations t WHERE t.episode_id = ${episodes.id}
      AND t.target_language = 'ko'
      AND (t.status = 'available' OR ${activeTranslationWork})
    )`
      )
    )
    .orderBy(asc(episodes.episodeNumber));
  return limit === undefined ? query : query.limit(limit);
}
