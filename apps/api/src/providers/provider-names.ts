import type { Provider } from '@prisma/client';

/** Names customers recognise, shown on the /pay page. */
export const PROVIDER_DISPLAY_NAMES: Record<Provider, string> = {
  PHONEPE_PG: 'PhonePe',
  PAYTM_PG: 'Paytm',
  RAZORPAY: 'Razorpay',
  CASHFREE: 'Cashfree',
  MANUAL_UPI: 'UPI',
};
