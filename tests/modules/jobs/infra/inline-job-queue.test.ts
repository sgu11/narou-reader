import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  createJobRun: vi.fn(),
  claimQueuedJob: vi.fn(),
  heartbeatJobRun: vi.fn(),
  updateJobRunResult: vi.fn(),
  markJobCompleted: vi.fn(),
  markJobFailed: vi.fn(),
  requeueJob: vi.fn(),
  deferJob: vi.fn(),
  handler: vi.fn(),
}));

vi.mock('@/modules/jobs/application/job-runs', () => mocks);

vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock('@/modules/jobs/application/job-handlers', () => ({
  getJobHandler: () => mocks.handler,
}));

import { InlineJobQueue } from '@/modules/jobs/infra/inline-job-queue';
import { TerminalJobError } from '@/modules/jobs/domain/terminal-job-error';

const JOB_ID = 'job-1';

function runningJob(attemptCount: number) {
  return {
    id: JOB_ID,
    jobType: 'catalog.ingest-all',
    payloadJson: JSON.stringify({ novelId: 'n-1' }),
    status: 'running',
    attemptCount,
    leaseToken: 'lease-1',
    leaseExpiresAt: new Date(Date.now() + 60_000),
    createdAt: new Date(),
    entityType: 'novel',
    entityId: 'n-1',
  };
}

describe('InlineJobQueue retry policy', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetAllMocks();
    mocks.handler.mockImplementation(() => {
      throw new Error('boom');
    });
    mocks.createJobRun.mockResolvedValue({ ...runningJob(0), status: 'queued' });
    let claimCount = 0;
    let due = true;
    mocks.claimQueuedJob.mockImplementation(() => {
      due = !due;
      if (due) return Promise.resolve(null);
      claimCount += 1;
      return Promise.resolve(runningJob(claimCount));
    });
    mocks.heartbeatJobRun.mockResolvedValue(true);
    mocks.updateJobRunResult.mockResolvedValue(true);
    mocks.markJobCompleted.mockResolvedValue(true);
    mocks.requeueJob.mockResolvedValue(true);
    mocks.markJobFailed.mockResolvedValue(true);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('requeues on a transient failure instead of failing permanently', async () => {
    const queue = new InlineJobQueue();
    await queue.enqueue('catalog.ingest-all', { novelId: 'n-1' });

    await vi.advanceTimersByTimeAsync(1);

    expect(mocks.requeueJob).toHaveBeenCalledTimes(1);
    expect(mocks.requeueJob).toHaveBeenCalledWith(
      expect.objectContaining({ jobId: JOB_ID, delayMs: 1_000 })
    );
    expect(mocks.markJobFailed).not.toHaveBeenCalled();
  });

  it('records a terminal translation rejection on the first attempt', async () => {
    mocks.handler.mockRejectedValue(
      new TerminalJobError('Verification rejected', 'RESIDUE_REPAIR_REJECTED')
    );
    const queue = new InlineJobQueue();
    await queue.enqueue('catalog.ingest-all', { novelId: 'n-1' });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(mocks.handler).toHaveBeenCalledTimes(1);
    expect(mocks.requeueJob).not.toHaveBeenCalled();
    expect(mocks.markJobCompleted).not.toHaveBeenCalled();
    expect(mocks.markJobFailed).toHaveBeenCalledWith(
      JOB_ID,
      'lease-1',
      expect.objectContaining({ stage: 'failed', errorCode: 'RESIDUE_REPAIR_REJECTED' })
    );
  });

  it('fails permanently after MAX_ATTEMPTS', async () => {
    const queue = new InlineJobQueue();
    await queue.enqueue('catalog.ingest-all', { novelId: 'n-1' });

    await vi.advanceTimersByTimeAsync(10_000);

    expect(mocks.requeueJob).toHaveBeenCalledTimes(2);
    expect(mocks.markJobFailed).toHaveBeenCalledTimes(1);
    expect(mocks.markJobFailed).toHaveBeenCalledWith(
      JOB_ID,
      'lease-1',
      expect.objectContaining({ errorMessage: 'boom' })
    );
  });

  it('preserves the latest progress snapshot when scheduling a retry', async () => {
    mocks.handler.mockImplementation(async (_payload, context) => {
      await context.updateProgress({ processed: 2, total: 5 });
      throw new Error('transient');
    });
    const queue = new InlineJobQueue();
    await queue.enqueue('catalog.ingest-all', { novelId: 'n-1' });

    await vi.advanceTimersByTimeAsync(1);

    expect(mocks.requeueJob).toHaveBeenCalledWith(
      expect.objectContaining({
        result: {
          processed: 2,
          total: 5,
          errorMessage: 'transient',
        },
      })
    );
  });
});
