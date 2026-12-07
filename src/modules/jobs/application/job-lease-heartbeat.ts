export const JOB_LEASE_HEARTBEAT_MS = 30_000;

/** Beat failures are swallowed. The caller owns the policy for marking the execution guard lost. */
export function createJobLeaseHeartbeat(
  beat: () => Promise<void>,
  intervalMs: number,
): () => void {
  const timer = setInterval(() => {
    void beat().catch(() => {});
  }, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
