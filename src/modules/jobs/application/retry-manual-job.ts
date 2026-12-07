import { getJobQueue } from "./job-queue";
import { getJobRun } from "./job-runs";
import { jobKinds, type JobKind } from "../domain/job-kind";

export const MANUAL_RETRY_REQUIRED = "manual-retry-required";

export type ManualJobRetryOutcome =
  | { kind: "not_found" }
  | {
      kind: "conflict";
      reason: "not_failed" | "not_manual_retry" | "unknown_job_type";
    }
  | {
      kind: "queued";
      sourceJobId: string;
      retryJobId: string;
      jobType: JobKind;
    };

export function isManualRetryRequiredResult(result: unknown): boolean {
  return (
    result !== null &&
    typeof result === "object" &&
    !Array.isArray(result) &&
    (result as Record<string, unknown>).recovery === MANUAL_RETRY_REQUIRED
  );
}

export function isKnownJobKind(jobType: string): jobType is JobKind {
  return (jobKinds as readonly string[]).includes(jobType);
}

export function manualRetryDedupeKey(sourceJobId: string): string {
  return `manual-retry:${sourceJobId}`;
}

/**
 * Only unsafe jobs failed by the lease reaper can be replayed. A replay leaves the original row
 * intact.
 */
export async function retryManualJob(
  sourceJobId: string,
): Promise<ManualJobRetryOutcome> {
  const source = await getJobRun(sourceJobId);
  if (!source) return { kind: "not_found" };
  if (source.status !== "failed") {
    return { kind: "conflict", reason: "not_failed" };
  }
  if (!isManualRetryRequiredResult(source.resultJson)) {
    return { kind: "conflict", reason: "not_manual_retry" };
  }
  if (!isKnownJobKind(source.jobType)) {
    return { kind: "conflict", reason: "unknown_job_type" };
  }

  const job = await getJobQueue().enqueue(source.jobType, source.payloadJson, {
    entityType: source.entityType ?? undefined,
    entityId: source.entityId ?? undefined,
    dedupeKey: manualRetryDedupeKey(source.id),
  });

  return {
    kind: "queued",
    sourceJobId: source.id,
    retryJobId: job.id,
    jobType: source.jobType,
  };
}
