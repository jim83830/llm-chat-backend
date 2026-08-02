/**
 * Errors the application throws on purpose.
 *
 * Anything extending `AppError` carries its own HTTP status and a stable
 * machine-readable code, and the error-handler plugin maps it to a response
 * without any route needing to know. Anything *not* extending it is by
 * definition unexpected, and is reported as a generic 500 with the detail kept
 * in the logs.
 */
export abstract class AppError extends Error {
  abstract readonly status: number;

  /** Stable identifier a client can branch on. Never change one casually. */
  abstract readonly code: string;

  /** Safe to expose: this is serialised into the response body. */
  details: Record<string, unknown> | undefined;

  constructor(message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = new.target.name;
    this.details = details;
  }

  /**
   * Add context an inner layer could not know.
   *
   * A provider adapter knows the upstream status; only the service above it
   * knows which message the caller should retry. Mutating on the way out is
   * safe because these errors are constructed here and rethrown immediately —
   * nothing else holds a reference.
   */
  withDetails(extra: Record<string, unknown>): this {
    this.details = { ...this.details, ...extra };
    return this;
  }
}

/**
 * Takes its code as an argument because callers want to distinguish which
 * thing was missing — `SESSION_NOT_FOUND` is far more useful to a client than
 * a bare `NOT_FOUND`.
 */
export class NotFoundError extends AppError {
  readonly status = 404;
  readonly code: string;

  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(message, details);
    this.code = code;
  }
}

/**
 * For input that passes schema validation but violates a domain rule. Purely
 * structural problems are rejected earlier, by Fastify's schema layer.
 */
export class ValidationError extends AppError {
  readonly status = 400;
  readonly code = "VALIDATION_ERROR";
}

/** The model provider was reachable but failed, or answered unusably. */
export class LlmUpstreamError extends AppError {
  readonly status = 502;
  readonly code = "LLM_UPSTREAM_ERROR";
}

/**
 * Distinct from LlmUpstreamError so a client can tell "retrying may help" from
 * "something is broken", and so slow-model alerts can be separated from
 * failing-model alerts.
 */
export class LlmTimeoutError extends AppError {
  readonly status = 504;
  readonly code = "LLM_TIMEOUT";
}
