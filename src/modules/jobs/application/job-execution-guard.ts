import type { JobExecutionGuard } from './job-queue';
import { heartbeatJobRun } from './job-runs';
import { JobLeaseLostError } from '../domain/job-lease-lost-error';

export interface ManagedJobExecutionGuard extends JobExecutionGuard {
  markLeaseLost(): void;
}

export function createJobExecutionGuard(input: {
  jobId: string;
  leaseToken: string;
}): ManagedJobExecutionGuard {
  let knownLost = false;

  return {
    async assertLease(db) {
      if (knownLost || !(await heartbeatJobRun(input.jobId, input.leaseToken, db))) {
        knownLost = true;
        throw new JobLeaseLostError(input.jobId);
      }
    },
    markLeaseLost() {
      knownLost = true;
    },
  };
}
