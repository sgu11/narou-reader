import type { EnqueuedJob } from '../domain/enqueued-job';
import type { JobKind } from '../domain/job-kind';
import type { DatabaseTransaction } from '@/lib/db/client';
import type { JobAdmission } from './novel-work-transaction';
import { env } from '@/lib/env';
import { InlineJobQueue } from '../infra/inline-job-queue';
import { RedisJobQueue } from '../infra/redis-job-queue';

export interface JobExecutionContext<TPayload = unknown> {
  job: EnqueuedJob<TPayload>;
  guard: JobExecutionGuard;
  updateProgress(result: Record<string, unknown>): Promise<void>;
}

export interface JobExecutionGuard {
  /** Call immediately before an external effect or durable write that requires a live lease. */
  assertLease(db?: DatabaseTransaction): Promise<void>;
}

export interface JobEnqueueOptions {
  entityType?: string;
  entityId?: string;
  delayMs?: number;
  dedupeKey?: string;
  admission?: JobAdmission;
}

export interface JobQueue {
  enqueue<TPayload>(
    kind: JobKind,
    payload: TPayload,
    options?: JobEnqueueOptions
  ): Promise<EnqueuedJob<TPayload>>;
}

let activeJobQueue: JobQueue | undefined;

export function getJobQueue(): JobQueue {
  if (!activeJobQueue) {
    activeJobQueue = env.REDIS_URL ? new RedisJobQueue() : new InlineJobQueue();
  }

  return activeJobQueue;
}

export function setJobQueue(jobQueue: JobQueue) {
  activeJobQueue = jobQueue;
}
