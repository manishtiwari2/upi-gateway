const dateTime = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});

/** A timestamp in Indian time, e.g. "12 Nov 2026, 3:45 pm". Empty for a missing value. */
export function formatDateTime(value: string | Date | null | undefined): string {
  if (!value) return '';
  const date = typeof value === 'string' ? new Date(value) : value;
  return Number.isNaN(date.getTime()) ? '' : dateTime.format(date);
}

/**
 * "12345.5" or "12345.50" becomes "₹12,345.50" with Indian digit grouping. Works on the string the API sent,
 * never on a float, so money is not rounded by the browser.
 */
export function formatRupees(amount: string | null | undefined): string {
  if (!amount) return '';
  const [whole, fraction = ''] = amount.split('.');
  const lastThree = whole.slice(-3);
  const rest = whole.slice(0, -3);
  const grouped = rest ? `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${lastThree}` : lastThree;
  return `₹${grouped}.${(fraction + '00').slice(0, 2)}`;
}

/** "phonepe_pg" -> "PhonePe", for labels. */
export const PROVIDER_NAMES: Record<string, string> = {
  manual_upi: 'Manual UPI',
  phonepe_pg: 'PhonePe',
  paytm_pg: 'Paytm',
  razorpay: 'Razorpay',
  cashfree: 'Cashfree',
};
