interface JobSnapshot<Result> {
  jobType: string;
  status: string;
  result: Result | null;
}

export function watchJob<Result>({
  id,
  intervalMs,
  startImmediately = false,
  visibleOnly = false,
  onSnapshot,
}: {
  id: string;
  intervalMs: number;
  startImmediately?: boolean;
  visibleOnly?: boolean;
  onSnapshot: (job: JobSnapshot<Result> | null, signal: AbortSignal) => void | Promise<void>;
}) {
  const controller = new AbortController();
  let inFlight = false;

  async function poll() {
    if (inFlight || controller.signal.aborted) return;
    inFlight = true;
    try {
      const res = await fetch(`/api/jobs/${id}`, {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]),
      });
      if (controller.signal.aborted || (!res.ok && res.status !== 404)) return;
      const job: JobSnapshot<Result> | null = res.status === 404 ? null : await res.json();
      if (controller.signal.aborted) return;
      if (!job || job.status === 'completed' || job.status === 'failed') {
        window.clearInterval(interval);
      }
      await onSnapshot(job, controller.signal);
    } catch {
    } finally {
      inFlight = false;
    }
  }

  const interval = window.setInterval(() => {
    if (!visibleOnly || document.visibilityState === 'visible') void poll();
  }, intervalMs);
  if (startImmediately) void poll();

  return () => {
    controller.abort();
    window.clearInterval(interval);
  };
}
