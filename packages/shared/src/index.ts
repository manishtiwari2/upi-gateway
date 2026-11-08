import { z } from 'zod';

/** Money is always integer paise. Never use floats for amounts. */
export function rupeesToPaise(rupees: string): bigint {
  if (!/^\d+(\.\d{1,2})?$/.test(rupees)) {
    throw new Error(`Invalid rupee amount: ${rupees}`);
  }
  const [whole, fraction = ''] = rupees.split('.');
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
}

export function formatPaise(paise: bigint): string {
  const sign = paise < 0n ? '-' : '';
  const abs = paise < 0n ? -paise : paise;
  return `${sign}₹${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`;
}

/** Request body for POST /v1/orders (amount in rupees as a string, e.g. "499.00"). */
export const createOrderSchema = z.object({
  amount: z.string().regex(/^\d+(\.\d{1,2})?$/, 'Amount must have at most 2 decimals'),
  client_order_id: z.string().max(64).regex(/^[A-Za-z0-9_-]+$/),
  payment_account_id: z.string().uuid().optional(),
  customer_name: z.string().max(100).optional(),
  customer_email: z.string().email().max(255).optional(),
  customer_mobile: z.string().max(20).optional(),
  note: z.string().max(50).optional(),
  redirect_url: z.string().url().startsWith('https://').max(500).optional(),
});

export type CreateOrderInput = z.infer<typeof createOrderSchema>;

export const WEBHOOK_EVENTS = [
  'order.paid',
  'order.expired',
  'order.utr_submitted',
  'order.utr_rejected',
  'refund.processed',
] as const;

export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];
