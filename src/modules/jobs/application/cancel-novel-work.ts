import { and, eq, inArray, isNotNull, or, sql } from 'drizzle-orm';
import { episodes, jobRuns, translationSessions, translations } from '@/lib/db/schema';
import { logger } from '@/lib/logger';
import { publishNovelEvent } from '@/modules/events/application/publish-event';
import { withNovelWork } from './novel-work-transaction';

const CANCEL_REASON = 'cancelled by user';

export interface CancelNovelWorkResult {
  cancelledJobs: number;
  cancelledTranslations: number;
  cancelledSessions: number;
}

/** Revokes current leases and queued successors atomically. */
export async function cancelNovelWork(novelId: string): Promise<CancelNovelWorkResult> {
  const result = await withNovelWork(novelId, async ({ db }) => {
    const now = new Date();
    const episodeIds = db
      .select({ id: episodes.id })
      .from(episodes)
      .where(eq(episodes.novelId, novelId));

    const cancelledSessions = await db
      .update(translationSessions)
      .set({ status: 'cancelled', leaseToken: null, leaseExpiresAt: null, updatedAt: now })
      .where(
        and(
          eq(translationSessions.novelId, novelId),
          inArray(translationSessions.status, ['active', 'paused_budget'])
        )
      )
      .returning({
        id: translationSessions.id,
        currentEpisodeId: sql<
          string | null
        >`${translationSessions.episodePlan}[${translationSessions.expectedNextIndex} + 1]`,
      });

    const cancelledSessionCurrentEpisodes = cancelledSessions
      .filter((s): s is { id: string; currentEpisodeId: string } => Boolean(s.currentEpisodeId))
      .map((s) =>
        and(eq(translations.sessionId, s.id), eq(translations.episodeId, s.currentEpisodeId))
      );

    const cancelledTranslations = await db
      .update(translations)
      .set({
        status: 'failed',
        errorCode: 'CANCELLED',
        errorMessage: CANCEL_REASON,
        processingToken: null,
        processingLeaseExpiresAt: null,
        completedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          inArray(translations.episodeId, episodeIds),
          or(
            inArray(translations.status, ['queued', 'processing']),
            and(
              eq(translations.status, 'failed'),
              inArray(translations.errorCode, ['TRANSLATION_ERROR', 'STALE_RECOVERY']),
              or(
                sql`${translations.id}::text IN (
                  SELECT j.payload_json->>'translationId'
                  FROM job_runs j
                  WHERE j.job_type = 'translation.episode'
                    AND j.status IN ('queued', 'running')
                )`,
                ...cancelledSessionCurrentEpisodes
              )
            )
          )
        )
      )
      .returning({ id: translations.id });

    const cancelledJobs = await db
      .update(jobRuns)
      .set({
        status: 'failed',
        resultJson: { errorMessage: CANCEL_REASON },
        leaseToken: null,
        leaseExpiresAt: null,
        completedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          inArray(jobRuns.status, ['queued', 'running']),
          or(
            and(eq(jobRuns.entityType, 'novel'), eq(jobRuns.entityId, novelId)),
            and(
              eq(jobRuns.entityType, 'episode'),
              inArray(
                jobRuns.entityId,
                db
                  .select({ id: sql<string>`${episodes.id}::text` })
                  .from(episodes)
                  .where(eq(episodes.novelId, novelId))
              )
            )
          )
        )
      )
      .returning({ id: jobRuns.id });

    await db
      .update(episodes)
      .set({
        fetchStatus: sql`case when ${episodes.fetchStatus} = 'fetching'
          then 'pending'::fetch_status else ${episodes.fetchStatus} end`,
        fetchLeaseToken: null,
        fetchLeaseExpiresAt: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(episodes.novelId, novelId),
          or(eq(episodes.fetchStatus, 'fetching'), isNotNull(episodes.fetchLeaseToken))
        )
      );

    return {
      cancelledJobs: cancelledJobs.length,
      cancelledTranslations: cancelledTranslations.length,
      cancelledSessions: cancelledSessions.length,
    };
  });

  logger.info('Cancelled novel background work', { novelId, ...result });
  await publishNovelEvent(novelId, {
    type: 'novel.episodes.changed',
    novelId,
    reason: 'translations.discarded',
    at: new Date().toISOString(),
  });
  return result;
}
