/** The runtime leaves retry accounting and ownership to the recovery path. */
export class JobLeaseLostError extends Error {
  constructor(jobId: string) {
    super(`Job lease is no longer owned: ${jobId}`);
    this.name = "JobLeaseLostError";
  }
}
