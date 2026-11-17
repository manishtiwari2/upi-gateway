/**
 * Response shapes of the public merchant API, as they go over the wire (dates are ISO strings).
 * They describe exactly what `toOrderResponse`, `toRefundResponse` and the list routes return, and feed the
 * OpenAPI document. `.meta({ id })` turns a schema into a named component there.
 */
import { z } from 'zod';

const isoDate = z.iso.datetime({ offset: true });
const rupees = z
  .string()
  .regex(/^\d+\.\d{2}$/)
  .meta({ description: 'Amount in rupees as a string with two decimals. Never a number.', example: '499.00' });
const environment = z.enum(['live', 'sandbox']).meta({
  description: '`sandbox` for `test_` API keys (no real money moves), `live` for `live_` keys.',
});

export const orderResponseSchema = z
  .object({
    order_no: z.string().meta({ description: 'Our order number. Use it in URLs and support requests.' }),
    client_order_id: z.string().meta({ description: 'Your own order id, as sent when the order was created.' }),
    environment,
    status: z.enum(['pending', 'paid', 'expired', 'cancelled']),
    amount: rupees,
    currency: z.literal('INR'),
    payment_url: z.url().meta({ description: 'Send the customer here to pay (our hosted /pay page).' }),
    upi_intent: z
      .string()
      .nullable()
      .meta({ description: '`upi://pay?...` link for live manual-UPI orders that are still pending; otherwise null.' }),
    payment_account_id: z.string().nullable(),
    provider_test_mode: z.boolean().nullable().meta({
      description: "True when the gateway account uses the provider's own sandbox. Null for manual UPI accounts.",
    }),
    customer: z.object({
      name: z.string().nullable(),
      email: z.string().nullable(),
      mobile: z.string().nullable(),
    }),
    note: z.string().nullable(),
    redirect_url: z.string().nullable(),
    utr: z.string().nullable().meta({ description: 'UPI reference of the accepted payment, once paid.' }),
    verified_by: z
      .enum(['provider', 'merchant_utr_review', 'admin_override', 'sandbox'])
      .nullable()
      .meta({ description: 'How the payment was confirmed. Null until paid.' }),
    utr_review: z.object({
      awaiting_review: z.boolean(),
      customer_utr: z.string().nullable(),
      submitted_at: isoDate.nullable(),
      attempts: z.number().int(),
      last_rejection_reason: z.string().nullable(),
    }),
    paid_at: isoDate.nullable(),
    expires_at: isoDate,
    created_at: isoDate,
  })
  .meta({ id: 'Order' });
export type OrderResponse = z.infer<typeof orderResponseSchema>;

export const refundResponseSchema = z
  .object({
    refund_id: z.string(),
    order_no: z.string(),
    client_refund_id: z.string().meta({ description: 'Your own refund reference. One refund per value per order.' }),
    amount: rupees,
    currency: z.literal('INR'),
    status: z
      .enum(['pending', 'processed', 'failed'])
      .meta({ description: '`pending`: asked for, not final yet. `processed` and `failed` are final.' }),
    reason: z.string().nullable(),
    created_at: isoDate,
    updated_at: isoDate,
  })
  .meta({ id: 'Refund' });
export type RefundResponse = z.infer<typeof refundResponseSchema>;

export const orderListResponseSchema = z
  .object({
    data: z.array(orderResponseSchema),
    next_cursor: z
      .string()
      .nullable()
      .meta({ description: 'Pass as `cursor` to get the next page. Null on the last page.' }),
  })
  .meta({ id: 'OrderList' });
export type OrderListResponse = z.infer<typeof orderListResponseSchema>;

export const refundListResponseSchema = z.object({ data: z.array(refundResponseSchema) }).meta({ id: 'RefundList' });
export type RefundListResponse = z.infer<typeof refundListResponseSchema>;

/**
 * Error body. Most errors carry `statusCode`, `message` and `error`; validation errors (400) carry `message` and
 * one entry per bad field in `errors`.
 */
export const errorResponseSchema = z
  .object({
    statusCode: z.number().int().optional(),
    message: z.string(),
    error: z.string().optional(),
    errors: z
      .array(z.object({ field: z.string(), message: z.string() }))
      .optional()
      .meta({ description: 'Only on validation errors: one entry per field that failed.' }),
  })
  .meta({ id: 'Error' });
export type ErrorResponse = z.infer<typeof errorResponseSchema>;
