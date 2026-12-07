export type JobStatusTone = "idle" | "active" | "danger";

export interface PublicJobStatus {
  running: number;
  queued: number;
  failedRecent: number;
  lastActivityAt: string | null;
  oldestQueuedAt: string | null;
}

export interface PublicSystemStatus {
  revision: string;
  jobs: PublicJobStatus;
  generatedAt: string;
}

export function formatJobStatus(jobs: PublicJobStatus): {
  label: string;
  tone: JobStatusTone;
} {
  const parts: string[] = [];
  if (jobs.running > 0) parts.push(`${jobs.running} running`);
  if (jobs.queued > 0) parts.push(`${jobs.queued} queued`);
  if (jobs.failedRecent > 0) parts.push(`${jobs.failedRecent} failed 24h`);

  if (parts.length === 0) {
    return { label: "jobs idle", tone: "idle" };
  }

  return {
    label: `jobs ${parts.join(" · ")}`,
    tone: jobs.failedRecent > 0 ? "danger" : "active",
  };
}
