import { and, asc, eq, gt, isNull, lte, sql, type SQLWrapper } from 'drizzle-orm';
import type { Database, DatabaseTransaction } from '@/lib/db/client';
import { episodes } from '@/lib/db/schema';
import { activeTranslationWork } from './active-translation-sql';
import type { ReadingWindow } from '../domain/reading-preparation';

// Drizzle drops interpolated column qualifiers in a single-table SELECT.
// The correlated subqueries need the outer episodes.id.
const episodeId = sql`"episodes"."id"`;

function hasKoreanTranslation(id: SQLWrapper) {
  return sql<boolean>`exists (select 1 from translations t where t.episode_id=${id}
    and t.target_language='ko' and t.status='available')`;
}

export function needsReadingPreparation(id: SQLWrapper, fetchStatus: SQLWrapper) {
  return sql<boolean>`(${fetchStatus}<>'fetched' or not ${hasKoreanTranslation(id)})`;
}

export function listReadingWindow(
  db: Database | DatabaseTransaction,
  novelId: string,
  { after, scope, through }: ReadingWindow
) {
  const query = db
    .select({
      id: episodes.id,
      number: episodes.episodeNumber,
      fetchStatus: episodes.fetchStatus,
      available: hasKoreanTranslation(episodeId),
      pending: sql<boolean>`exists (select 1 from translations t where t.episode_id=${episodeId}
      and t.target_language='ko' and ${activeTranslationWork})`,
    })
    .from(episodes)
    .where(
      and(
        eq(episodes.novelId, novelId),
        gt(episodes.episodeNumber, after),
        through === undefined ? undefined : lte(episodes.episodeNumber, through),
        isNull(episodes.orphanedAt),
        needsReadingPreparation(episodeId, episodes.fetchStatus)
      )
    )
    .orderBy(asc(episodes.episodeNumber), asc(episodes.id));
  return scope === 'all' ? query : query.limit(scope);
}
