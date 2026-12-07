import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  heartbeatJobRun: vi.fn(),
}));

vi.mock('@/modules/jobs/application/job-runs', () => ({
  heartbeatJobRun: mocks.heartbeatJobRun,
}));

import { createJobExecutionGuard } from '@/modules/jobs/application/job-execution-guard';
import { JobLeaseLostError } from '@/modules/jobs/domain/job-lease-lost-error';

describe('job execution guard', () => {
  const input = { jobId: 'job-1', leaseToken: 'lease-1' };

  beforeEach(() => {
    mocks.heartbeatJobRun.mockReset();
  });

  it('allows a delivery that still owns its live persisted lease', async () => {
    mocks.heartbeatJobRun.mockResolvedValue(true);
    const guard = createJobExecutionGuard(input);

    await expect(guard.assertLease()).resolves.toBeUndefined();
    expect(mocks.heartbeatJobRun).toHaveBeenCalledWith(input.jobId, input.leaseToken, undefined);
  });

  it('fails closed after the persisted lease is no longer owned', async () => {
    mocks.heartbeatJobRun.mockResolvedValue(false);
    const guard = createJobExecutionGuard(input);

    await expect(guard.assertLease()).rejects.toBeInstanceOf(JobLeaseLostError);
    await expect(guard.assertLease()).rejects.toBeInstanceOf(JobLeaseLostError);
    expect(mocks.heartbeatJobRun).toHaveBeenCalledTimes(1);
  });

  it('honours a heartbeat-reported lease loss without another DB check', async () => {
    const guard = createJobExecutionGuard(input);
    guard.markLeaseLost();

    await expect(guard.assertLease()).rejects.toBeInstanceOf(JobLeaseLostError);
    expect(mocks.heartbeatJobRun).not.toHaveBeenCalled();
  });
});
