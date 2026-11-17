/**
 * UTRs identify a customer's bank transfer. Logs keep only the last 4 digits: enough to match a support
 * request, not enough to replay or look up the payment.
 */
export function maskUtr(utr: string | null | undefined): string {
  if (!utr) return '';
  const digits = String(utr);
  return digits.length <= 4 ? '****' : `${'*'.repeat(digits.length - 4)}${digits.slice(-4)}`;
}

/**
 * For free text that may quote data (error messages, Prisma errors, URLs): masks 12-digit runs (UTRs), removes
 * bearer tokens and secret-looking prefixes (whsec_, sk_live_, sk_test_), and cuts query strings off URLs.
 */
export function scrubText(text: string): string {
  return text
    .replace(/\b\d{12}\b/g, (utr) => maskUtr(utr))
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/\b(whsec_|sk_live_|sk_test_)[A-Za-z0-9_-]+/g, '$1[REDACTED]')
    .replace(/(https?:\/\/[^\s?#"']+)\?[^\s#"']*/gi, '$1?[REDACTED]');
}

/**
 * A log-safe one-line description of an error. Prisma errors are reduced to their code and target, because
 * their messages repeat query arguments (which can include UTRs or emails).
 */
export function describeErrorSafely(error: unknown): string {
  const candidate = error as { name?: string; code?: unknown; meta?: { target?: unknown }; message?: string } | null;
  if (candidate?.name?.startsWith('PrismaClient')) {
    const target = candidate.meta?.target === undefined ? '' : ` on ${JSON.stringify(candidate.meta.target)}`;
    return `${candidate.name}${typeof candidate.code === 'string' ? ` ${candidate.code}` : ''}${target}`;
  }
  return scrubText(error instanceof Error ? error.message : String(error));
}
