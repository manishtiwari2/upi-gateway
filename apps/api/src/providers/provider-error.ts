/**
 * Failure while talking to a payment provider. The message is built from the
 * kind and status only: never from the provider's response text or our
 * request, so it is always safe to log.
 */
export class ProviderError extends Error {
  constructor(
    readonly kind: 'network' | 'timeout' | 'http' | 'invalid_response',
    readonly status?: number,
  ) {
    super(status ? `provider ${kind} (${status})` : `provider ${kind}`);
    this.name = 'ProviderError';
  }
}

/**
 * Short label for logs. Only ProviderError messages are included (they are
 * built from fixed words); any other error shows its class name alone, since
 * its message could contain request or response text.
 */
export function describeError(error: unknown): string {
  if (error instanceof ProviderError) return error.message;
  return error instanceof Error ? error.name : 'unknown error';
}
