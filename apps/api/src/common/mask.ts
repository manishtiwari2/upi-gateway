/**
 * UTRs identify a customer's bank transfer. Logs keep only the last 4 digits: enough to match a support
 * request, not enough to replay or look up the payment.
 */
export function maskUtr(utr: string | null | undefined): string {
  if (!utr) return '';
  const digits = String(utr);
  return digits.length <= 4 ? '****' : `${'*'.repeat(digits.length - 4)}${digits.slice(-4)}`;
}
