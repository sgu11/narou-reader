import { randomUUID } from 'crypto';
import { logger } from '@/lib/logger';
import { publishJobToQueue, publishJobWithDelay } from '../application/job-runtime';
import type { JobEnqueueOptions, JobQueue } from '../application/job-queue';
import { createJobRun } from '../application/job-runs';
import type { EnqueuedJob } from '../domain/enqueued-job';
import type { JobKind } from '../domain/job-kind';

export class RedisJobQueue implements JobQueue {
  async enqueue<TPayload>(
    kind: JobKind,
    payload: TPayload,
    options?: JobEnqueueOptions
  ): Promise<EnqueuedJob<TPayload>> {
    const now = new Date();
    const delayMs = Math.max(0, options?.delayMs ?? 0);
    const scheduledAt = delayMs > 0 ? new Date(now.getTime() + delayMs) : undefined;
    const run = await createJobRun(
      {
        jobId: randomUUID(),
        jobType: kind,
        payload,
        entityType: options?.entityType,
        entityId: options?.entityId,
        dedupeKey: options?.dedupeKey,
        scheduledAt,
      },
      options?.admission?.db
    );
    const job: EnqueuedJob<TPayload> = {
      id: run.id,
      kind,
      payload,
      runner: 'redis',
      acceptedAt: run.createdAt.toISOString(),
      entityType: run.entityType,
      entityId: run.entityId,
    };

    const deliver = async () => {
      if (run.created && delayMs > 0) {
        await publishJobWithDelay(job.id, delayMs);
      } else if (
        run.status === 'queued' &&
        (!run.scheduledAt || run.scheduledAt.getTime() <= now.getTime())
      ) {
        await publishJobToQueue(job.id);
      }
    };
    if (options?.admission) options.admission.afterCommit(deliver);
    else await deliver();

    logger.info('Redis job accepted', {
      jobId: job.id,
      kind: job.kind,
      deduplicated: !run.created,
    });

    return job;
  }
}
