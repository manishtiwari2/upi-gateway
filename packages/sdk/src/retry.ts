export interface RetryPolicy {
  /** Extra attempts after the first one. */
  maxRetries: number;
  /** First wait; doubles each time. */
  baseDelayMs: number;
  maxDelayMs: number;
}

export const DEFAULT_RETRY: RetryPolicy = { maxRetries: 2, baseDelayMs: 500, maxDelayMs: 8_000 };

/** Only answers that may succeed on a second try: rate limit and server errors. 4xx are final. */
export function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

/**
 * Exponential backoff with full jitter (random between 0 and the cap), so many clients do not retry in step.
 * A server's Retry-After wins when it is longer, capped at maxDelayMs.
 */
export function retryDelayMs(
  attempt: number,
  policy: RetryPolicy,
  retryAfterMs: number | null = null,
  random: () => number = Math.random,
): number {
  const cap = Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** attempt);
  const jittered = Math.round(random() * cap);
  return retryAfterMs === null ? jittered : Math.min(policy.maxDelayMs, Math.max(jittered, retryAfterMs));
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
