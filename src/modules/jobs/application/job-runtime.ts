import {
  clearWorkerReadiness,
  initializeWorkerReadiness,
  refreshWorkerReadiness,
} from '../infra/worker-readiness';
import { logger } from '@/lib/logger';
import { recordJobRetry, recordRecoveredStaleJob } from '@/lib/ops-metrics';
import { createRedisConnection, getRedisClient } from '@/lib/redis/client';
import { getJobHandler } from './job-handlers';
import { recoverStaleTranslations } from '@/modules/translation/application/recover-stale-translations';
import {
  claimQueuedJob,
  deferJob,
  failExpiredJob,
  heartbeatJobRun,
  listExpiredRunningJobs,
  markJobCompleted,
  markJobFailed,
  recoverExpiredJob,
  requeueJob,
  shouldAutoRecoverExpiredJob,
  updateJobRunResult,
  type JobRunResult,
} from './job-runs';
import { createJobExecutionGuard } from './job-execution-guard';
import { createJobLeaseHeartbeat } from './job-lease-heartbeat';
import type { JobExecutionContext } from './job-queue';
import { JobDeferredError } from '../domain/job-deferred-error';
import { JobLeaseLostError } from '../domain/job-lease-lost-error';
import { TerminalJobError } from '../domain/terminal-job-error';
import type { EnqueuedJob } from '../domain/enqueued-job';
import type { JobKind } from '../domain/job-kind';

const queueKeys = {
  pending: 'shosetu:jobs:pending',
  delayed: 'shosetu:jobs:delayed',
} as const;

const runtimeConfig = {
  popTimeoutSeconds: 5,
  maxAttempts: 3,
  delayedPollLimit: 100,
  recoveryLimit: 100,
  recoverEveryMs: 30_000,
  heartbeatEveryMs: 30_000,
} as const;

const MOVE_DELAYED_LUA = `
  local ids = redis.call('ZRANGEBYSCORE', KEYS[1], 0, ARGV[1], 'LIMIT', 0, tonumber(ARGV[2]))
  if #ids == 0 then return 0 end
  for i, id in ipairs(ids) do
    local removed = redis.call('ZREM', KEYS[1], id)
    if removed == 1 then
      redis.call('RPUSH', KEYS[2], id)
    end
  end
  return #ids
`;

export async function publishJobToQueue(jobId: string) {
  const redis = await getRedisClient();
  await redis.rPush(queueKeys.pending, jobId);
}

export async function publishJobWithDelay(jobId: string, delayMs: number) {
  const redis = await getRedisClient();
  await redis.zAdd(queueKeys.delayed, {
    score: Date.now() + delayMs,
    value: jobId,
  });
}

export async function startJobWorker() {
  await initializeWorkerReadiness();
  const redis = await createRedisConnection();
  let shuttingDown = false;
  let lastRecoveryAt = 0;
  let lastReadinessAt = 0;

  const shutdown = async () => {
    shuttingDown = true;
    await clearWorkerReadiness();
    await redis.quit();
  };

  process.on('SIGINT', () => {
    void shutdown();
  });
  process.on('SIGTERM', () => {
    void shutdown();
  });

  logger.info('Job worker started');

  try {
    await recoverStaleRunningJobs();
    await recoverStaleTranslations();
  } catch (error) {
    logger.warn('Startup recovery sweep failed', {
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }

  while (!shuttingDown) {
    try {
      await moveDelayedJobsToPending();
      if (Date.now() - lastRecoveryAt >= runtimeConfig.recoverEveryMs) {
        await recoverStaleRunningJobs();
        await recoverStaleTranslations();
        lastRecoveryAt = Date.now();
      }

      if (Date.now() - lastReadinessAt >= 30_000) {
        await refreshWorkerReadiness();
        lastReadinessAt = Date.now();
      }
      const wake = await redis.lPop(queueKeys.pending);
      if (shuttingDown) break;
      const claimed = await claimQueuedJob();
      if (!claimed) {
        if (!wake) await redis.blPop(queueKeys.pending, runtimeConfig.popTimeoutSeconds);
        continue;
      }

      await processJob(claimed);
    } catch (error) {
      logger.error('Job worker loop failed', {
        error: error instanceof Error ? error.message : 'Unknown error',
      });
      await sleep(1000);
    }
  }

  await clearWorkerReadiness();
  logger.info('Job worker stopped');
}

async function processJob(claimed: NonNullable<Awaited<ReturnType<typeof claimQueuedJob>>>) {
  const jobId = claimed.id;
  const handler = getJobHandler(claimed.jobType as JobKind);
  const payload = claimed.payloadJson;
  const attemptCount = claimed.attemptCount;
  const leaseToken = claimed.leaseToken;

  if (!leaseToken) {
    logger.error('Claimed job without a lease token', { jobId });
    return;
  }

  if (!handler) {
    await markJobFailed(jobId, leaseToken, {
      errorMessage: `No handler registered for ${claimed.jobType}`,
    });
    return;
  }

  const job: EnqueuedJob = {
    id: claimed.id,
    kind: claimed.jobType as JobKind,
    payload,
    runner: 'redis',
    acceptedAt: claimed.createdAt.toISOString(),
    entityType: claimed.entityType,
    entityId: claimed.entityId,
  };

  let latestResult: JobRunResult = {};
  const guard = createJobExecutionGuard({ jobId, leaseToken });
  const context: JobExecutionContext = {
    job,
    guard,
    updateProgress: async (result) => {
      await guard.assertLease();
      latestResult = {
        ...latestResult,
        ...result,
      };

      const updated = await updateJobRunResult(jobId, leaseToken, latestResult);
      if (!updated) {
        guard.markLeaseLost();
        throw new JobLeaseLostError(jobId);
      }
    },
  };

  const stopHeartbeat = createJobLeaseHeartbeat(async () => {
    const renewed = await heartbeatJobRun(jobId, leaseToken);
    if (!renewed) guard.markLeaseLost();
    else await refreshWorkerReadiness();
  }, runtimeConfig.heartbeatEveryMs);

  try {
    const result = await handler(payload, context);
    const finalResult = result
      ? {
          ...latestResult,
          ...result,
        }
      : latestResult;

    await guard.assertLease();
    const completed = await markJobCompleted(jobId, leaseToken, finalResult);
    if (!completed) {
      guard.markLeaseLost();
      throw new JobLeaseLostError(jobId);
    }
  } catch (error) {
    if (error instanceof JobLeaseLostError) {
      logger.warn('Job delivery lost its execution lease', {
        jobId,
        jobType: claimed.jobType,
      });
      return;
    }

    if (error instanceof JobDeferredError) {
      try {
        await guard.assertLease();
      } catch (leaseError) {
        if (leaseError instanceof JobLeaseLostError) {
          logger.warn('Deferred job lost its execution lease', {
            jobId,
            jobType: claimed.jobType,
          });
          return;
        }
        throw leaseError;
      }
      const deferred = await deferJob({
        jobId,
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
        await publishJobWithDelay(jobId, error.delayMs);
      }
      return;
    }

    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    const errorResult = {
      ...latestResult,
      errorMessage,
      ...(error instanceof TerminalJobError && { stage: 'failed', errorCode: error.code }),
    };

    try {
      await guard.assertLease();
    } catch (leaseError) {
      if (leaseError instanceof JobLeaseLostError) {
        logger.warn('Failed job lost its execution lease before retry', {
          jobId,
          jobType: claimed.jobType,
        });
        return;
      }
      throw leaseError;
    }

    if (!(error instanceof TerminalJobError) && attemptCount < runtimeConfig.maxAttempts) {
      const delayMs = getRetryDelayMs(attemptCount);
      const requeued = await requeueJob({
        jobId,
        leaseToken,
        result: errorResult,
        delayMs,
      });
      if (!requeued) {
        return;
      }
      await publishJobWithDelay(jobId, delayMs);
      await recordJobRetry(claimed.jobType);

      logger.warn('Job scheduled for retry', {
        jobId,
        attemptCount,
        errorMessage,
      });
      return;
    }

    const failed = await markJobFailed(jobId, leaseToken, errorResult);
    if (!failed) {
      return;
    }

    logger.error('Job failed permanently', {
      jobId,
      attemptCount,
      errorMessage,
    });
  } finally {
    stopHeartbeat();
  }
}

export const __createHeartbeatForTest = createJobLeaseHeartbeat;

async function moveDelayedJobsToPending() {
  const redis = await getRedisClient();
  await redis.sendCommand([
    'EVAL',
    MOVE_DELAYED_LUA,
    '2',
    queueKeys.delayed,
    queueKeys.pending,
    String(Date.now()),
    String(runtimeConfig.delayedPollLimit),
  ]);
}

async function recoverStaleRunningJobs() {
  const staleJobs = await listExpiredRunningJobs({
    limit: runtimeConfig.recoveryLimit,
  });

  for (const job of staleJobs) {
    if (!job.leaseToken) continue;

    if (shouldAutoRecoverExpiredJob(job.jobType)) {
      const requeued = await recoverExpiredJob({
        jobId: job.id,
        leaseToken: job.leaseToken,
        result: { errorMessage: 'Recovered expired job lease' },
      });
      if (!requeued) continue;
      await publishJobToQueue(job.id);
      await recordRecoveredStaleJob();
      continue;
    }

    const failed = await failExpiredJob({
      jobId: job.id,
      leaseToken: job.leaseToken,
      result: {
        errorMessage: 'Expired job lease requires manual retry',
        recovery: 'manual-retry-required',
      },
    });
    if (failed) {
      logger.warn('Expired non-idempotent job marked for manual retry', {
        jobId: job.id,
        jobType: job.jobType,
      });
    }
  }
}

function getRetryDelayMs(attemptCount: number) {
  return Math.min(60_000, 1_000 * 2 ** Math.max(0, attemptCount - 1));
}

export const __getRetryDelayMsForTest = getRetryDelayMs;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
