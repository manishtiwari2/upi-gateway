/** One field that failed validation (400). */
export interface FieldError {
  field: string;
  message: string;
}

export interface SmartUpiErrorOptions {
  status?: number | null;
  code?: string | null;
  requestId?: string | null;
  errors?: FieldError[];
  cause?: unknown;
}

/**
 * Every error the client throws. `status` is the HTTP status (null when no answer arrived), `code` a short
 * machine-readable name, `requestId` the server's request id when it sent one (quote it to support).
 */
export class SmartUpiError extends Error {
  readonly status: number | null;
  readonly code: string | null;
  readonly requestId: string | null;
  readonly errors: FieldError[];

  constructor(message: string, options: SmartUpiErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = new.target.name;
    this.status = options.status ?? null;
    this.code = options.code ?? null;
    this.requestId = options.requestId ?? null;
    this.errors = options.errors ?? [];
  }
}

/** 400: the request was not valid. See `errors` for each field. */
export class ValidationError extends SmartUpiError {}
/** 401: missing or wrong API key or secret. */
export class AuthenticationError extends SmartUpiError {}
/** 403: suspended merchant, or a live key before the account is approved. */
export class PermissionError extends SmartUpiError {}
/** 404: not found (also for other merchants' data and the other environment's data). */
export class NotFoundError extends SmartUpiError {}
/** 409: the thing is in a state that does not allow this, or the id was already used. */
export class ConflictError extends SmartUpiError {}
/** 422: a business rule failed (plan limit, refund over the paid amount, reused idempotency key). */
export class UnprocessableError extends SmartUpiError {}
/** 429: too many requests. `retryAfterMs` comes from the Retry-After header when sent. */
export class RateLimitError extends SmartUpiError {
  readonly retryAfterMs: number | null;

  constructor(message: string, options: SmartUpiErrorOptions & { retryAfterMs?: number | null } = {}) {
    super(message, options);
    this.retryAfterMs = options.retryAfterMs ?? null;
  }
}
/** 5xx: the server failed. Safe to retry for reads and idempotent creates. */
export class ServerError extends SmartUpiError {}
/** No answer: DNS, connection or TLS failure. */
export class ConnectionError extends SmartUpiError {}
/** No answer within the timeout. */
export class TimeoutError extends SmartUpiError {}
