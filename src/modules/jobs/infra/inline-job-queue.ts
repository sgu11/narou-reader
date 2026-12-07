import { randomUUID } from 'crypto';
import { logger } from '@/lib/logger';
import { getJobHandler } from '../application/job-handlers';
import type { JobEnqueueOptions, JobExecutionContext, JobQueue } from '../application/job-queue';
import { JobDeferredError } from '../domain/job-deferred-error';
import {
  claimQueuedJob,
  createJobRun,
  deferJob,
  heartbeatJobRun,
  markJobCompleted,
  markJobFailed,
  requeueJob,
  updateJobRunResult,
  type JobRunResult,
} from '../application/job-runs';
import { createJobExecutionGuard } from '../application/job-execution-guard';
import {
  createJobLeaseHeartbeat,
  JOB_LEASE_HEARTBEAT_MS,
} from '../application/job-lease-heartbeat';
import type { EnqueuedJob } from '../domain/enqueued-job';
import type { JobKind } from '../domain/job-kind';
import { JobLeaseLostError } from '../domain/job-lease-lost-error';
import { TerminalJobError } from '../domain/terminal-job-error';

const MAX_ATTEMPTS = 3;

function retryDelayMs(attemptCount: number) {
  return Math.min(60_000, 1_000 * 2 ** Math.max(0, attemptCount - 1));
}

export class InlineJobQueue implements JobQueue {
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
      runner: 'inline',
      acceptedAt: run.createdAt.toISOString(),
      entityType: run.entityType,
      entityId: run.entityId,
    };

    logger.info('Inline job accepted', {
      jobId: job.id,
      kind: job.kind,
    });

    const deliver = () => {
      if (run.status === 'queued') {
        const remainingDelay = Math.max(
          0,
          (run.scheduledAt?.getTime() ?? now.getTime()) - now.getTime()
        );
        setTimeout(() => {
          void this.runDue();
        }, remainingDelay);
      }
    };
    if (options?.admission) options.admission.afterCommit(deliver);
    else deliver();

    return job;
  }

  private async runDue() {
    for (let claimed = await claimQueuedJob(); claimed; claimed = await claimQueuedJob()) {
      await this.run(claimed);
    }
  }

  private async run(claimed: NonNullable<Awaited<ReturnType<typeof claimQueuedJob>>>) {
    if (!claimed.leaseToken) return;
    const leaseToken = claimed.leaseToken;

    const job: EnqueuedJob<unknown> = {
      id: claimed.id,
      kind: claimed.jobType as JobKind,
      payload: claimed.payloadJson,
      runner: 'inline',
      acceptedAt: claimed.createdAt.toISOString(),
      entityType: claimed.entityType,
      entityId: claimed.entityId,
    };

    logger.info('Inline job started', {
      jobId: job.id,
      kind: job.kind,
    });

    let latestResult: JobRunResult = {};
    const guard = createJobExecutionGuard({ jobId: job.id, leaseToken });
    const stopHeartbeat = createJobLeaseHeartbeat(async () => {
      const renewed = await heartbeatJobRun(job.id, leaseToken);
      if (!renewed) guard.markLeaseLost();
    }, JOB_LEASE_HEARTBEAT_MS);
    try {
      const handler = getJobHandler(job.kind) as (
        payload: unknown,
        context: JobExecutionContext<unknown>
      ) => Promise<JobRunResult | void>;

      if (!handler) {
        await markJobFailed(job.id, leaseToken, {
          errorMessage: `No handler registered for ${job.kind}`,
        });
        return;
      }

      const context: JobExecutionContext<unknown> = {
        job,
        guard,
        updateProgress: async (result) => {
          await guard.assertLease();
          latestResult = {
            ...latestResult,
            ...result,
          };

          const updated = await updateJobRunResult(job.id, leaseToken, latestResult);
          if (!updated) {
            guard.markLeaseLost();
            throw new JobLeaseLostError(job.id);
          }
        },
      };

      const result = await handler(job.payload, context);
      const finalResult = result
        ? {
            ...latestResult,
            ...result,
          }
        : latestResult;

      await guard.assertLease();
      const completed = await markJobCompleted(job.id, leaseToken, finalResult);
      if (!completed) {
        guard.markLeaseLost();
        throw new JobLeaseLostError(job.id);
      }

      logger.info('Inline job completed', {
        jobId: job.id,
        kind: job.kind,
      });
    } catch (error) {
      if (error instanceof JobLeaseLostError) {
        logger.warn('Inline job delivery lost its execution lease', {
          jobId: job.id,
          kind: job.kind,
        });
        return;
      }

      if (error instanceof JobDeferredError) {
        try {
          await guard.assertLease();
        } catch (leaseError) {
          if (leaseError instanceof JobLeaseLostError) {
            logger.warn('Deferred inline job lost its execution lease', {
              jobId: job.id,
              kind: job.kind,
            });
            return;
          }
          throw leaseError;
        }
        const deferred = await deferJob({
          jobId: job.id,
          leaseToken,
          delayMs: error.delayMs,
          result: {
            ...latestResult,
            ...error.result,
            deferred: true,
            deferredReason: error.message,
          },
        });
        if (deferred) {
          setTimeout(() => {
            void this.runDue();
          }, error.delayMs);
        }
        return;
      }

      const errorMessage = error instanceof Error ? error.message : 'Unknown error';

      try {
        await guard.assertLease();
      } catch (leaseError) {
        if (leaseError instanceof JobLeaseLostError) {
          logger.warn('Failed inline job lost its execution lease', {
            jobId: job.id,
            kind: job.kind,
          });
          return;
        }
        throw leaseError;
      }

      if (!(error instanceof TerminalJobError) && claimed.attemptCount < MAX_ATTEMPTS) {
        const delayMs = retryDelayMs(claimed.attemptCount);
        const requeued = await requeueJob({
          jobId: job.id,
          leaseToken,
          result: {
            ...latestResult,
            errorMessage,
          },
          delayMs,
        });
        if (!requeued) {
          guard.markLeaseLost();
          return;
        }
        setTimeout(() => {
          void this.runDue();
        }, delayMs);
        logger.warn('Inline job scheduled for retry', {
          jobId: job.id,
          kind: job.kind,
          attemptCount: claimed.attemptCount,
          errorMessage,
        });
        return;
      }

      const failed = await markJobFailed(job.id, leaseToken, {
        errorMessage,
        ...(error instanceof TerminalJobError && {
          ...latestResult,
          stage: 'failed',
          errorCode: error.code,
        }),
      });
      if (!failed) {
        guard.markLeaseLost();
        return;
      }

      logger.error('Inline job failed', {
        jobId: job.id,
        kind: job.kind,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    } finally {
      stopHeartbeat();
    }
  }
}
