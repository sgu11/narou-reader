import { randomUUID } from 'crypto';
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lte, or, sql } from 'drizzle-orm';
import { getDb, type DatabaseTransaction } from '@/lib/db/client';
import { jobRuns } from '@/lib/db/schema';
import { SYSTEM_OWNER_USER_ID } from '@/modules/translation/domain/constants';
import type { JobKind } from '../domain/job-kind';
import { jobQueuePriority } from '@/modules/translation/application/translation-queue-priority';

export interface JobRunResult {
  [key: string]: unknown;
}

export const JOB_LEASE_MS = 20 * 60 * 1000;

export function isJobLeaseExpired(leaseExpiresAt: Date | null, now: Date = new Date()): boolean {
  return leaseExpiresAt !== null && leaseExpiresAt <= now;
}

export function shouldAutoRecoverExpiredJob(jobType: string): boolean {
  return (
    jobType === 'translation.episode' ||
    jobType === 'translation.session-advance' ||
    jobType === 'translation.session-summary'
  );
}

export function canRecoverObservedExpiredJob(input: {
  observedLeaseToken: string | null;
  currentLeaseToken: string | null;
  currentLeaseExpiresAt: Date | null;
  now: Date;
}): boolean {
  return (
    input.observedLeaseToken === input.currentLeaseToken &&
    isJobLeaseExpired(input.currentLeaseExpiresAt, input.now)
  );
}

export function canRenewObservedJobLease(input: {
  currentStatus: 'queued' | 'running' | 'completed' | 'failed';
  observedLeaseToken: string;
  currentLeaseToken: string | null;
  currentLeaseExpiresAt: Date | null;
  now: Date;
}): boolean {
  return (
    input.currentStatus === 'running' &&
    input.observedLeaseToken === input.currentLeaseToken &&
    input.currentLeaseExpiresAt !== null &&
    input.currentLeaseExpiresAt > input.now
  );
}

export interface CreatedJobRun {
  id: string;
  jobType: string;
  payloadJson: unknown;
  entityType: string | null;
  entityId: string | null;
  createdAt: Date;
  scheduledAt: Date | null;
  status: 'queued' | 'running' | 'completed' | 'failed';
  created: boolean;
}

export async function createJobRun(
  input: {
    jobId: string;
    jobType: JobKind;
    payload: unknown;
    entityType?: string;
    entityId?: string;
    dedupeKey?: string;
    scheduledAt?: Date;
  },
  db: Pick<DatabaseTransaction, 'insert' | 'select'> = getDb()
): Promise<CreatedJobRun> {
  const [created] = await db
    .insert(jobRuns)
    .values({
      id: input.jobId,
      jobType: input.jobType,
      entityType: input.entityType ?? null,
      entityId: input.entityId ?? null,
      status: 'queued',
      attemptCount: 0,
      payloadJson: input.payload,
      resultJson: null,
      dedupeKey: input.dedupeKey ?? null,
      scheduledAt: input.scheduledAt ?? null,
      updatedAt: new Date(),
    })
    .onConflictDoNothing()
    .returning({
      id: jobRuns.id,
      jobType: jobRuns.jobType,
      payloadJson: jobRuns.payloadJson,
      entityType: jobRuns.entityType,
      entityId: jobRuns.entityId,
      createdAt: jobRuns.createdAt,
      scheduledAt: jobRuns.scheduledAt,
      status: jobRuns.status,
    });

  if (created) {
    return { ...created, created: true };
  }

  if (!input.dedupeKey) {
    throw new Error('Job run insert conflicted without a dedupe key');
  }

  const [existing] = await db
    .select({
      id: jobRuns.id,
      jobType: jobRuns.jobType,
      payloadJson: jobRuns.payloadJson,
      entityType: jobRuns.entityType,
      entityId: jobRuns.entityId,
      createdAt: jobRuns.createdAt,
      scheduledAt: jobRuns.scheduledAt,
      status: jobRuns.status,
    })
    .from(jobRuns)
    .where(
      and(eq(jobRuns.dedupeKey, input.dedupeKey), inArray(jobRuns.status, ['queued', 'running']))
    )
    .limit(1);

  if (!existing) {
    throw new Error('Active deduplicated job disappeared before it could be read');
  }

  return { ...existing, created: false };
}

export async function updateJobRunResult(
  jobId: string,
  leaseToken: string,
  result: JobRunResult
): Promise<boolean> {
  const db = getDb();
  const now = new Date();

  const updated = await db
    .update(jobRuns)
    .set({
      resultJson: result,
      updatedAt: now,
    })
    .where(
      and(
        eq(jobRuns.id, jobId),
        eq(jobRuns.status, 'running'),
        eq(jobRuns.leaseToken, leaseToken),
        gt(jobRuns.leaseExpiresAt, now)
      )
    )
    .returning({ id: jobRuns.id });

  return updated.length > 0;
}

export async function heartbeatJobRun(
  jobId: string,
  leaseToken: string,
  db: Pick<DatabaseTransaction, 'update'> = getDb()
): Promise<boolean> {
  const now = new Date();

  const updated = await db
    .update(jobRuns)
    .set({
      leaseExpiresAt: new Date(now.getTime() + JOB_LEASE_MS),
      updatedAt: now,
    })
    .where(
      and(
        eq(jobRuns.id, jobId),
        eq(jobRuns.status, 'running'),
        eq(jobRuns.leaseToken, leaseToken),
        gt(jobRuns.leaseExpiresAt, now)
      )
    )
    .returning({ id: jobRuns.id });

  return updated.length > 0;
}

export async function markJobCompleted(
  jobId: string,
  leaseToken: string,
  result: JobRunResult
): Promise<boolean> {
  const db = getDb();
  const now = new Date();

  const updated = await db
    .update(jobRuns)
    .set({
      status: 'completed',
      resultJson: result,
      completedAt: now,
      leaseToken: null,
      leaseExpiresAt: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(jobRuns.id, jobId),
        eq(jobRuns.status, 'running'),
        eq(jobRuns.leaseToken, leaseToken),
        gt(jobRuns.leaseExpiresAt, now)
      )
    )
    .returning({ id: jobRuns.id });

  return updated.length > 0;
}

export async function markJobFailed(
  jobId: string,
  leaseToken: string,
  result: JobRunResult
): Promise<boolean> {
  const db = getDb();
  const now = new Date();

  const updated = await db
    .update(jobRuns)
    .set({
      status: 'failed',
      resultJson: result,
      completedAt: now,
      leaseToken: null,
      leaseExpiresAt: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(jobRuns.id, jobId),
        eq(jobRuns.status, 'running'),
        eq(jobRuns.leaseToken, leaseToken),
        gt(jobRuns.leaseExpiresAt, now)
      )
    )
    .returning({ id: jobRuns.id });

  return updated.length > 0;
}

export async function claimQueuedJob(jobId?: string) {
  const db = getDb();
  const now = new Date();
  const leaseToken = randomUUID();
  const due = and(
    eq(jobRuns.status, 'queued'),
    or(isNull(jobRuns.scheduledAt), lte(jobRuns.scheduledAt, now))
  );
  const next = db
    .select({ id: jobRuns.id })
    .from(jobRuns)
    .where(due)
    .orderBy(jobQueuePriority, asc(jobRuns.createdAt), asc(jobRuns.id))
    .limit(1)
    .for('update', { skipLocked: true });

  const [row] = await db
    .update(jobRuns)
    .set({
      status: 'running',
      attemptCount: sql`${jobRuns.attemptCount} + 1`,
      startedAt: now,
      completedAt: null,
      leaseToken,
      leaseExpiresAt: new Date(now.getTime() + JOB_LEASE_MS),
      updatedAt: now,
    })
    .where(and(eq(jobRuns.id, jobId ?? sql`(${next})`), due))
    .returning({
      id: jobRuns.id,
      jobType: jobRuns.jobType,
      payloadJson: jobRuns.payloadJson,
      attemptCount: jobRuns.attemptCount,
      leaseToken: jobRuns.leaseToken,
      createdAt: jobRuns.createdAt,
      entityType: jobRuns.entityType,
      entityId: jobRuns.entityId,
    });

  return row ?? null;
}

export async function requeueJob(input: {
  jobId: string;
  leaseToken: string | null;
  result?: JobRunResult;
  delayMs?: number;
}): Promise<boolean> {
  const db = getDb();
  const now = new Date();
  const scheduledAt =
    input.delayMs && input.delayMs > 0 ? new Date(now.getTime() + input.delayMs) : null;

  const updated = await db
    .update(jobRuns)
    .set({
      status: 'queued',
      resultJson: input.result ?? null,
      completedAt: null,
      scheduledAt,
      leaseToken: null,
      leaseExpiresAt: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(jobRuns.id, input.jobId),
        eq(jobRuns.status, 'running'),
        input.leaseToken === null
          ? isNull(jobRuns.leaseToken)
          : eq(jobRuns.leaseToken, input.leaseToken),
        input.leaseToken === null ? isNull(jobRuns.leaseExpiresAt) : gt(jobRuns.leaseExpiresAt, now)
      )
    )
    .returning({ id: jobRuns.id });

  return updated.length > 0;
}

/** Reschedules a delivery waiting for another owner without consuming a retry attempt. */
export async function deferJob(input: {
  jobId: string;
  leaseToken: string;
  result?: JobRunResult;
  delayMs: number;
}): Promise<boolean> {
  const db = getDb();
  const now = new Date();
  const scheduledAt = new Date(now.getTime() + Math.max(0, input.delayMs));

  const updated = await db
    .update(jobRuns)
    .set({
      status: 'queued',
      attemptCount: sql`greatest(0, ${jobRuns.attemptCount} - 1)`,
      resultJson: input.result ?? null,
      completedAt: null,
      scheduledAt,
      leaseToken: null,
      leaseExpiresAt: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(jobRuns.id, input.jobId),
        eq(jobRuns.status, 'running'),
        eq(jobRuns.leaseToken, input.leaseToken),
        gt(jobRuns.leaseExpiresAt, now)
      )
    )
    .returning({ id: jobRuns.id });

  return updated.length > 0;
}

export async function recoverExpiredJob(input: {
  jobId: string;
  leaseToken: string;
  result: JobRunResult;
  now?: Date;
}): Promise<boolean> {
  const db = getDb();
  const now = input.now ?? new Date();
  const updated = await db
    .update(jobRuns)
    .set({
      status: 'queued',
      resultJson: input.result,
      completedAt: null,
      scheduledAt: null,
      leaseToken: null,
      leaseExpiresAt: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(jobRuns.id, input.jobId),
        eq(jobRuns.status, 'running'),
        eq(jobRuns.leaseToken, input.leaseToken),
        lte(jobRuns.leaseExpiresAt, now)
      )
    )
    .returning({ id: jobRuns.id });
  return updated.length > 0;
}

export async function failExpiredJob(input: {
  jobId: string;
  leaseToken: string;
  result: JobRunResult;
  now?: Date;
}): Promise<boolean> {
  const db = getDb();
  const now = input.now ?? new Date();
  const updated = await db
    .update(jobRuns)
    .set({
      status: 'failed',
      resultJson: input.result,
      completedAt: now,
      scheduledAt: null,
      leaseToken: null,
      leaseExpiresAt: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(jobRuns.id, input.jobId),
        eq(jobRuns.status, 'running'),
        eq(jobRuns.leaseToken, input.leaseToken),
        lte(jobRuns.leaseExpiresAt, now)
      )
    )
    .returning({ id: jobRuns.id });
  return updated.length > 0;
}

export async function getJobRun(jobId: string) {
  const db = getDb();

  const [row] = await db.select().from(jobRuns).where(eq(jobRuns.id, jobId)).limit(1);

  return row ?? null;
}

export async function getLatestNovelJobForUser(input: {
  novelId: string;
  userId: string;
  includeSystemOwner?: boolean;
}) {
  const db = getDb();
  const ownerCondition = input.includeSystemOwner
    ? or(
        sql`${jobRuns.payloadJson}->>'ownerUserId' = ${input.userId}`,
        sql`${jobRuns.payloadJson}->>'ownerUserId' = ${SYSTEM_OWNER_USER_ID}`
      )
    : sql`${jobRuns.payloadJson}->>'ownerUserId' = ${input.userId}`;

  const [row] = await db
    .select()
    .from(jobRuns)
    .where(
      and(
        eq(jobRuns.entityType, 'novel'),
        eq(jobRuns.entityId, input.novelId),
        inArray(jobRuns.status, ['queued', 'running']),
        ownerCondition
      )
    )
    .orderBy(desc(jobRuns.createdAt))
    .limit(1);

  return row ?? null;
}

export async function getLatestNovelJob(novelId: string) {
  const db = getDb();

  const [row] = await db
    .select()
    .from(jobRuns)
    .where(
      and(
        eq(jobRuns.entityType, 'novel'),
        eq(jobRuns.entityId, novelId),
        inArray(jobRuns.status, ['queued', 'running'])
      )
    )
    .orderBy(desc(jobRuns.createdAt))
    .limit(1);

  return row ?? null;
}

export async function getActiveJobByKindAndEntity(input: {
  jobType: JobKind;
  entityType: string;
  entityId: string;
}) {
  const db = getDb();

  const [row] = await db
    .select()
    .from(jobRuns)
    .where(
      and(
        eq(jobRuns.jobType, input.jobType),
        eq(jobRuns.entityType, input.entityType),
        eq(jobRuns.entityId, input.entityId),
        inArray(jobRuns.status, ['queued', 'running'])
      )
    )
    .orderBy(desc(jobRuns.createdAt))
    .limit(1);

  return row ?? null;
}

export interface RecentFailedJob {
  id: string;
  jobType: string;
  entityType: string | null;
  entityId: string | null;
  errorMessage: string | null;
  completedAt: Date | null;
}

export async function listRecentFailedNovelJobs(
  novelId: string,
  userId: string,
  limit = 10
): Promise<RecentFailedJob[]> {
  const db = getDb();

  const rows = await db
    .select({
      id: jobRuns.id,
      jobType: jobRuns.jobType,
      entityType: jobRuns.entityType,
      entityId: jobRuns.entityId,
      resultJson: jobRuns.resultJson,
      completedAt: jobRuns.completedAt,
    })
    .from(jobRuns)
    .where(
      and(
        eq(jobRuns.status, 'failed'),
        sql`${jobRuns.resultJson}->>'errorMessage' is distinct from 'cancelled by user'`,
        or(
          and(eq(jobRuns.entityType, 'novel'), eq(jobRuns.entityId, novelId)),
          sql`${jobRuns.payloadJson}->>'novelId' = ${novelId}`
        ),
        sql`${jobRuns.payloadJson}->>'ownerUserId' IN (${userId}, ${SYSTEM_OWNER_USER_ID})`,
        sql`${jobRuns.completedAt} > now() - interval '24 hours'`
      )
    )
    .orderBy(desc(jobRuns.completedAt))
    .limit(limit);

  return rows.map((row) => ({
    id: row.id,
    jobType: row.jobType,
    entityType: row.entityType,
    entityId: row.entityId,
    errorMessage: extractErrorMessage(row.resultJson),
    completedAt: row.completedAt,
  }));
}

function extractErrorMessage(result: unknown): string | null {
  if (!result || typeof result !== 'object') {
    return null;
  }
  const message = (result as Record<string, unknown>).errorMessage;
  return typeof message === 'string' ? message : null;
}

export async function listExpiredRunningJobs(input: { now?: Date; limit?: number }) {
  const db = getDb();
  const now = input.now ?? new Date();

  return db
    .select({
      id: jobRuns.id,
      leaseToken: jobRuns.leaseToken,
      jobType: jobRuns.jobType,
    })
    .from(jobRuns)
    .where(
      and(
        eq(jobRuns.status, 'running'),
        isNotNull(jobRuns.leaseExpiresAt),
        lte(jobRuns.leaseExpiresAt, now)
      )
    )
    .orderBy(asc(jobRuns.leaseExpiresAt), asc(jobRuns.updatedAt))
    .limit(input.limit ?? 100);
}

export function getJobOwnerUserId(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') {
    return null;
  }

  const ownerUserId = (payload as Record<string, unknown>).ownerUserId;
  return typeof ownerUserId === 'string' ? ownerUserId : null;
}
