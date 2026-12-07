/**
 * The runtime reschedules the same delivery at the supplied boundary without consuming a
 * failure retry.
 */
export class JobDeferredError extends Error {
  readonly delayMs: number;
  readonly result: Record<string, unknown>;

  constructor(message: string, delayMs: number, result: Record<string, unknown> = {}) {
    super(message);
    this.name = "JobDeferredError";
    this.delayMs = Math.max(0, delayMs);
    this.result = result;
  }
}
