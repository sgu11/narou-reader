export class AppError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly statusCode: number = 500,
  ) {
    super(message);
    this.name = this.constructor.name;
  }
}

export class NotFoundError extends AppError {
  constructor(resource: string, id?: string) {
    super(
      id ? `${resource} not found: ${id}` : `${resource} not found`,
      "NOT_FOUND",
      404,
    );
  }
}

export class ValidationError extends AppError {
  constructor(message: string, public readonly fields?: Record<string, string>) {
    super(message, "VALIDATION_ERROR", 400);
  }
}

export class ConfigurationError extends AppError {
  constructor(setting: string) {
    super(`${setting} is not configured`, "CONFIGURATION_ERROR", 500);
  }
}

export class ExternalApiError extends AppError {
  constructor(
    provider: string,
    public readonly externalStatus: number,
    detail?: string,
  ) {
    super(
      detail ? `${provider} API error ${externalStatus}: ${detail}` : `${provider} API error ${externalStatus}`,
      "EXTERNAL_API_ERROR",
      502,
    );
  }
}

export class TranslationError extends AppError {
  constructor(message: string) {
    super(message, "TRANSLATION_ERROR", 500);
  }
}

export class RateLimitError extends AppError {
  constructor(public readonly retryAfterMs?: number) {
    super("Rate limit exceeded", "RATE_LIMIT_ERROR", 429);
  }
}
