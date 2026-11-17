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
