export class TerminalJobError extends Error {
  constructor(
    message: string,
    readonly code: string
  ) {
    super(message);
    this.name = 'TerminalJobError';
  }
}
