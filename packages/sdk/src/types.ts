/**
 * Shapes the SmartUPI API returns. They mirror the server's response schemas (`@upi/shared` responses.ts);
 * the integration test in apps/api checks real SDK results against those schemas, so drift is caught.
 * Amounts are rupee strings ("499.00"); dates are ISO 8601 strings.
 */

export type Environment = 'live' | 'sandbox';

export type OrderStatus = 'pending' | 'paid' | 'expired' | 'cancelled';

export interface Order {
  order_no: string;
  client_order_id: string;
  environment: Environment;
  status: OrderStatus;
  amount: string;
  currency: 'INR';
  /** Send the customer here to pay. */
  payment_url: string;
  upi_intent: string | null;
  payment_account_id: string | null;
  provider_test_mode: boolean | null;
  customer: { name: string | null; email: string | null; mobile: string | null };
  note: string | null;
  redirect_url: string | null;
  utr: string | null;
  verified_by: 'provider' | 'merchant_utr_review' | 'admin_override' | 'sandbox' | null;
  utr_review: {
    awaiting_review: boolean;
    customer_utr: string | null;
    submitted_at: string | null;
    attempts: number;
    last_rejection_reason: string | null;
  };
  paid_at: string | null;
  expires_at: string;
  created_at: string;
}

export interface CreateOrderParams {
  /** Rupees as a string, "1.00" to "100000.00". Never a number. */
  amount: string;
  /** Your own order id: letters, digits, `_` and `-`, at most 64. */
  client_order_id: string;
  payment_account_id?: string;
  customer_name?: string;
  customer_email?: string;
  customer_mobile?: string;
  note?: string;
  /** https only; its domain must be in your allowed redirect domains. */
  redirect_url?: string;
}

export interface ListOrdersParams {
  status?: OrderStatus;
  /** 1 to 100, default 20. */
  limit?: number;
  cursor?: string;
}

export interface OrderList {
  data: Order[];
  next_cursor: string | null;
}

export type RefundStatus = 'pending' | 'processed' | 'failed';

export interface Refund {
  refund_id: string;
  order_no: string;
  client_refund_id: string;
  amount: string;
  currency: 'INR';
  /** `pending` until final; `processed` and `failed` are final. */
  status: RefundStatus;
  reason: string | null;
  created_at: string;
  updated_at: string;
}

export interface CreateRefundParams {
  /** Rupees as a string. All refunds of an order together can never exceed its amount. */
  amount: string;
  /** Your own refund reference. The same value returns the same refund, so retries are safe. */
  client_refund_id: string;
  reason?: string;
}

export interface RefundList {
  data: Refund[];
}

export type WebhookEventType =
  | 'order.paid'
  | 'order.expired'
  | 'order.cancelled'
  | 'order.utr_submitted'
  | 'order.utr_rejected'
  | 'refund.created'
  | 'refund.processed'
  | 'refund.failed'
  | 'webhook.test';

/** The JSON body of a webhook. The same event can arrive more than once: skip repeats by `id`. */
export interface WebhookEvent {
  id: string;
  type: WebhookEventType;
  api_version: string;
  created_at: string;
  environment: Environment;
  data: { order?: Order; refund?: Refund; message?: string };
}
