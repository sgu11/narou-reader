import { randomUUID } from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { getDefaultUserId } from '@/lib/auth/default-user';
import { getDb } from '@/lib/db/client';
import { translationSessions, translations } from '@/lib/db/schema';
import { publishNovelEvent } from '@/modules/events/application/publish-event';
import { getJobQueue } from '@/modules/jobs/application/job-queue';
import { withNovelWork } from '@/modules/jobs/application/novel-work-transaction';
import type { SessionAdvancePayload } from './translation-sessions';

export type RecoverStalledSessionResult =
  | { status: 'not_found'; remaining: 0 }
  | { status: 'not_stalled'; remaining: 0 }
  | { status: 'closed_empty'; remaining: 0 }
  | { status: 'resumed'; remaining: number };

export async function recoverStalledSession(
  sessionId: string
): Promise<RecoverStalledSessionResult> {
  const [target] = await getDb()
    .select({ novelId: translationSessions.novelId })
    .from(translationSessions)
    .where(eq(translationSessions.id, sessionId))
    .limit(1);

  if (!target) {
    return { status: 'not_found', remaining: 0 };
  }

  const outcome = await withNovelWork<RecoverStalledSessionResult>(
    target.novelId,
    async (admission) => {
      const tx = admission.db;
      const [session] = await tx
        .select({
          id: translationSessions.id,
          novelId: translationSessions.novelId,
          status: translationSessions.status,
          expectedNextIndex: translationSessions.expectedNextIndex,
          episodePlan: translationSessions.episodePlan,
          skippedIndexes: translationSessions.skippedIndexes,
          leaseExpiresAt: translationSessions.leaseExpiresAt,
          creatorUserId: translationSessions.creatorUserId,
        })
        .from(translationSessions)
        .where(eq(translationSessions.id, sessionId))
        .for('update')
        .limit(1);

      if (!session || session.status !== 'active') {
        return { status: 'not_stalled' as const, remaining: 0 };
      }

      const now = new Date();
      if (session.leaseExpiresAt && session.leaseExpiresAt > now) {
        return { status: 'not_stalled' as const, remaining: 0 };
      }

      const [delivery] = await tx.execute<{ has_delivery: boolean }>(sql`
      select exists (
        select 1 from job_runs j
        where j.status in ('queued', 'running')
          and j.entity_type = 'novel'
          and j.entity_id = ${session.novelId}::text
          and j.job_type in ('translation.session-advance', 'translation.session-summary')
          and j.payload_json->>'sessionId' = ${session.id}::text
          and j.payload_json->>'currentIndex' = ${String(session.expectedNextIndex)}
      ) as has_delivery
    `);
      if (delivery?.has_delivery) {
        return { status: 'not_stalled' as const, remaining: 0 };
      }

      if (!session.episodePlan) {
        return { status: 'not_stalled' as const, remaining: 0 };
      }
      const plan = session.episodePlan;
      const skipped = new Set(session.skippedIndexes ?? []);
      let nextIndex = session.expectedNextIndex;
      while (nextIndex < plan.length && skipped.has(nextIndex)) {
        nextIndex += 1;
      }

      let remaining = 0;
      for (let i = nextIndex; i < plan.length; i += 1) {
        if (!skipped.has(i)) remaining += 1;
      }

      if (remaining === 0) {
        await tx
          .update(translations)
          .set({
            status: 'failed',
            errorCode: 'CANCELLED',
            errorMessage: 'Session closed with no remaining chapters',
            processingToken: null,
            processingLeaseExpiresAt: null,
            completedAt: now,
            updatedAt: now,
          })
          .where(
            and(
              eq(translations.sessionId, session.id),
              inArray(translations.status, ['queued', 'processing'])
            )
          );
        const skippedBefore = [...skipped].filter((i) => i < session.expectedNextIndex).length;
        const done = Math.max(0, session.expectedNextIndex - skippedBefore);
        await tx
          .update(translationSessions)
          .set({
            status: done > 0 ? 'completed' : 'cancelled',
            leaseToken: null,
            leaseExpiresAt: null,
            updatedAt: now,
          })
          .where(eq(translationSessions.id, session.id));
        return { status: 'closed_empty' as const, remaining: 0 };
      }

      await tx
        .update(translations)
        .set({
          status: 'failed',
          errorCode: 'STALE_RECOVERY',
          errorMessage: 'Session recovered after stall',
          processingToken: null,
          processingLeaseExpiresAt: null,
          updatedAt: now,
        })
        .where(
          and(
            eq(translations.sessionId, session.id),
            inArray(translations.status, ['queued', 'processing'])
          )
        );

      await tx
        .update(translationSessions)
        .set({
          expectedNextIndex: nextIndex,
          leaseToken: null,
          leaseExpiresAt: null,
          updatedAt: now,
        })
        .where(eq(translationSessions.id, session.id));

      const payload: SessionAdvancePayload = {
        sessionId: session.id,
        novelId: session.novelId,
        ownerUserId: session.creatorUserId ?? getDefaultUserId(),
        episodeIds: plan,
        currentIndex: nextIndex,
      };

      await getJobQueue().enqueue('translation.session-advance', payload, {
        admission,
        entityType: 'novel',
        entityId: session.novelId,
        dedupeKey: `translation-session:${session.id}:advance:${nextIndex}:recover:${randomUUID().slice(0, 8)}`,
      });

      return { status: 'resumed' as const, remaining };
    }
  );

  if (outcome.status === 'resumed' || outcome.status === 'closed_empty') {
    try {
      await publishNovelEvent(target.novelId, {
        type: 'novel.episodes.changed',
        novelId: target.novelId,
        reason: 'translation.progress',
        at: new Date().toISOString(),
      });
    } catch {}
  }

  return outcome;
}
