import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import type { Database, DatabaseTransaction } from '@/lib/db/client';
import { episodes, translations } from '@/lib/db/schema';
import { activeTranslationWork } from '@/modules/translation/application/active-translation-sql';
import { hasMatchingWarning } from '@/modules/translation/application/quality-warning-sql';
import type { EpisodeListItem } from '../api/schemas';

export function getEpisodeListTranslations(db: Database | DatabaseTransaction) {
  const columns = {
    status: translations.status,
    modelName: translations.modelName,
    processingStartedAt: translations.processingStartedAt,
  };
  const koreanEpisode = and(
    eq(translations.episodeId, episodes.id),
    eq(translations.targetLanguage, 'ko')
  );
  const recentOrder = [desc(translations.createdAt), desc(translations.id)];
  const availableOrder = [
    desc(translations.isCanonical),
    desc(translations.createdAt),
    desc(translations.id),
  ];
  const recent = db
    .select({
      ...columns,
      status: sql<
        EpisodeListItem['translationStatus']
      >`case when ${translations.status} = 'failed' and ${translations.errorCode} = 'CANCELLED' then null else ${translations.status} end`.as(
        'latest_work_status'
      ),
    })
    .from(translations)
    .where(koreanEpisode)
    .orderBy(...recentOrder)
    .limit(1)
    .as('recent_translation');
  const available = db
    .select({
      ...columns,
      id: translations.id,
      bodyParagraphCount: translations.bodyParagraphCount,
      qualityWarnings: translations.qualityWarnings,
    })
    .from(translations)
    .where(and(koreanEpisode, eq(translations.status, 'available')))
    .orderBy(...availableOrder)
    .limit(1)
    .as('available_translation');

  return {
    recent,
    available,
    hasActionableWarning: sql<boolean>`${hasMatchingWarning(available.qualityWarnings, { actionable: true })}`,
    paragraphCounts: {
      sourceParagraphs: episodes.bodyParagraphCount,
      translatedParagraphs: available.bodyParagraphCount,
    },
  };
}

export interface EpisodeQualityFlag {
  episodeId: string;
  editionId: string;
  hasActionableWarning: boolean;
}

export async function listEpisodeQualityFlags(
  db: Database | DatabaseTransaction,
  novelId: string
): Promise<EpisodeQualityFlag[]> {
  const { available, hasActionableWarning } = getEpisodeListTranslations(db);
  return db
    .select({ episodeId: episodes.id, editionId: available.id, hasActionableWarning })
    .from(episodes)
    .innerJoinLateral(available, sql`true`)
    .where(
      and(
        eq(episodes.novelId, novelId),
        isNull(episodes.orphanedAt),
        hasMatchingWarning(available.qualityWarnings, {})
      )
    );
}

export function episodeWorkStatus(status: EpisodeListItem['translationStatus'], planned: boolean) {
  if (status === 'processing') return status;
  if (planned) return 'queued';
  return status === 'available' ? null : status;
}

export function getParagraphShortfall({
  fetchStatus,
  sourceParagraphs,
  translatedParagraphs,
}: {
  fetchStatus: EpisodeListItem['fetchStatus'];
  sourceParagraphs: number;
  translatedParagraphs: number | null;
}): EpisodeListItem['paragraphShortfall'] {
  return fetchStatus === 'fetched' &&
    translatedParagraphs !== null &&
    translatedParagraphs < sourceParagraphs
    ? { sourceParagraphs, translatedParagraphs }
    : null;
}

export async function listParagraphShortfallEpisodeIds(
  db: Database | DatabaseTransaction,
  novelId: string,
  options?: { excludeActive?: boolean }
) {
  const { available, paragraphCounts } = getEpisodeListTranslations(db);
  const conditions = [eq(episodes.novelId, novelId), eq(episodes.fetchStatus, 'fetched')];
  if (options?.excludeActive) {
    conditions.push(
      sql`NOT EXISTS (
        SELECT 1 FROM translations t
        WHERE t.episode_id = ${episodes.id}
          AND t.target_language = 'ko'
          AND ${activeTranslationWork}
      )`
    );
  }
  const rows = await db
    .select({ id: episodes.id, fetchStatus: episodes.fetchStatus, ...paragraphCounts })
    .from(episodes)
    .innerJoinLateral(available, sql`true`)
    .where(and(...conditions))
    .orderBy(episodes.episodeNumber);
  return rows.filter(getParagraphShortfall).map(({ id }) => id);
}
