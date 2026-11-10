import { createHmac } from 'node:crypto';
import { CASHFREE_API_VERSION } from '../src/providers/cashfree/cashfree.provider';
import { ProviderError } from '../src/providers/provider-error';
import type { ProviderHttpRequest, ProviderHttpResponse } from '../src/providers/provider-http.client';
import { gatewayCredentials } from './helpers';

/**
 * In-memory Cashfree, shaped after the official docs. Every request must carry
 * the documented auth headers and fields, so a wrong request fails the test
 * instead of passing silently.
 */
export const CF_CREDS = gatewayCredentials('cashfree');

/** Cashfree prints times as ISO 8601 with the +05:30 offset. */
export function istIso(date: Date): string {
  return new Date(date.getTime() + 330 * 60_000).toISOString().replace(/\.\d{3}Z$/, '+05:30');
}

/** A webhook as Cashfree sends it: the exact body text, plus the two signature headers. */
export function cashfreeWebhook(
  type: string,
  orderNo: string | null,
  options: { secret?: string; timestamp?: string; paymentId?: string } = {},
) {
  const body = JSON.stringify({
    data: {
      order: { order_id: orderNo, order_amount: 499, order_currency: 'INR' },
      payment: { cf_payment_id: options.paymentId ?? '1111', payment_status: 'SUCCESS', payment_amount: 499 },
      customer_details: { customer_id: 'x', customer_phone: '9999999999' },
    },
    event_time: istIso(new Date()),
    type,
  });
  const timestamp = options.timestamp ?? String(Date.now());
  const signature = createHmac('sha256', options.secret ?? CF_CREDS.client_secret)
    .update(timestamp + body)
    .digest('base64');
  return { body, headers: { 'x-webhook-timestamp': timestamp, 'x-webhook-signature': signature } };
}

export interface CfPayment {
  cf_payment_id: string;
  order_id: string;
  entity: 'payment';
  payment_currency: string;
  order_amount: number;
  is_captured: boolean;
  payment_group: string;
  payment_method: { upi: { upi_id: string } };
  payment_amount: number;
  payment_time: string;
  payment_completion_time?: string;
  payment_status: string;
  bank_reference: string;
}

export interface CfPayOptions {
  amount?: number;
  currency?: string;
  status?: string;
  isCaptured?: boolean;
  completedAt?: Date | null; // null = leave it out
  id?: string;
  /** Put the payment on another order id (it must not count for ours). */
  onOrder?: string;
}

interface CfOrder {
  orderNo: string;
  sessionId: string;
  amount: number;
  payments: CfPayment[];
}

interface CfRefund {
  cf_refund_id: string;
  refund_id: string;
  order_id: string;
  refund_amount: number;
  refund_status: string;
}

export class CashfreeMock {
  requests: ProviderHttpRequest[] = [];
  orders = new Map<string, CfOrder>();
  refunds: CfRefund[] = [];
  /** Added to the amount of the order the mock returns (to prove a wrong answer is rejected). */
  createAmountDelta = 0;
  failNext: { on: string; mode: 'timeout' | 'network' | 'http500' | 'http429' | 'badjson' } | null = null;
  /** The next Create Order is carried out, but the caller gets a timeout instead of the answer. */
  loseNextCreateAnswer = false;
  private counter = 0;

  createRequests() {
    return this.requests.filter((r) => r.method === 'POST' && r.url.endsWith('/pg/orders'));
  }
  paymentsRequests() {
    return this.requests.filter((r) => r.method === 'GET' && r.url.endsWith('/payments'));
  }
  /** The customer paid (or failed). Fields not given default to a matching, fresh, successful UPI payment. */
  pay(orderNo: string, options: CfPayOptions = {}): CfPayment {
    const order = this.orders.get(orderNo);
    if (!order) throw new Error(`mock has no order ${orderNo}`);
    this.counter += 1;
    const completed = options.completedAt === undefined ? new Date() : options.completedAt;
    const payment: CfPayment = {
      cf_payment_id: options.id ?? `cfpay${this.counter}`,
      order_id: options.onOrder ?? orderNo,
      entity: 'payment',
      payment_currency: options.currency ?? 'INR',
      order_amount: order.amount,
      is_captured: options.isCaptured ?? true,
      payment_group: 'upi',
      payment_method: { upi: { upi_id: 'LEAKCHECK-customer@upi' } },
      payment_amount: options.amount ?? order.amount,
      payment_time: istIso(new Date()),
      payment_status: options.status ?? 'SUCCESS',
      bank_reference: 'P78112898712',
    };
    if (completed) payment.payment_completion_time = istIso(completed);
    order.payments.push(payment);
    return payment;
  }
  settleRefund(refundId: string, status: string) {
    const refund = this.refunds.find((r) => r.refund_id === refundId);
    if (!refund) throw new Error(`mock has no refund ${refundId}`);
    refund.refund_status = status;
  }

  async handle(req: ProviderHttpRequest): Promise<ProviderHttpResponse> {
    await Promise.resolve(); // behave like a real network call: failures are rejections, never synchronous throws
    this.requests.push(req);
    const failure = this.failNext && req.url.includes(this.failNext.on) ? this.failNext : null;
    if (failure) {
      this.failNext = null;
      if (failure.mode === 'timeout') throw new ProviderError('timeout');
      if (failure.mode === 'network') throw new ProviderError('network');
      if (failure.mode === 'http500') return { status: 500, body: { code: 'internal_error', type: 'api_error' } };
      if (failure.mode === 'http429')
        return { status: 429, body: { code: 'rate_limit_error', type: 'rate_limit_error' } };
      return { status: 200, body: null };
    }

    const url = new URL(req.url);
    expectTrue(['sandbox.cashfree.com', 'api.cashfree.com'].includes(url.host), 'host');
    expectTrue(url.pathname.startsWith('/pg/'), 'path prefix /pg');
    const h = req.headers ?? {};
    expectTrue(h['x-api-version'] === CASHFREE_API_VERSION, 'x-api-version');
    if (h['x-client-id'] !== CF_CREDS.client_id || h['x-client-secret'] !== CF_CREDS.client_secret) {
      return {
        status: 401,
        body: { message: 'authentication Failed', code: 'authentication_error', type: 'authentication_error' },
      };
    }
    if (req.method === 'POST') expectTrue(h['Content-Type'] === 'application/json', 'JSON content type');

    const path = url.pathname.slice('/pg'.length);
    if (req.method === 'POST' && path === '/orders') return this.createOrder(req.body ?? '');
    let m = /^\/orders\/([^/]+)$/.exec(path);
    if (req.method === 'GET' && m) return this.getOrder(m[1]);
    m = /^\/orders\/([^/]+)\/payments$/.exec(path);
    if (req.method === 'GET' && m) return this.orderPayments(m[1]);
    m = /^\/orders\/([^/]+)\/refunds$/.exec(path);
    if (req.method === 'POST' && m) return this.createRefund(m[1], req.body ?? '');
    m = /^\/orders\/([^/]+)\/refunds\/([^/]+)$/.exec(path);
    if (req.method === 'GET' && m) return this.getRefund(m[1], m[2]);
    return { status: 404, body: { message: 'bad URL, please check API documentation', code: 'request_failed' } };
  }

  private createOrder(text: string): ProviderHttpResponse {
    // The amount must be written as an exact two-decimal JSON number, never produced by float arithmetic.
    const literal = /"order_amount":(\d+\.\d{2}),/.exec(text);
    expectTrue(literal !== null, 'order_amount written as a two-decimal number');
    const body = JSON.parse(text) as Record<string, unknown>;
    expectTrue(
      typeof body.order_id === 'string' && /^[A-Za-z0-9_-]{3,45}$/.test(body.order_id),
      'order_id (3-45 chars)',
    );
    expectTrue(body.order_currency === 'INR', 'order_currency');
    const customer = body.customer_details as Record<string, unknown> | undefined;
    expectTrue(typeof customer?.customer_id === 'string', 'customer_details.customer_id');
    const meta = body.order_meta as Record<string, string> | undefined;
    expectTrue(typeof meta?.return_url === 'string' && meta.return_url.includes('/pay/'), 'order_meta.return_url');
    expectTrue(
      typeof meta?.notify_url === 'string' && meta.notify_url.includes('/v1/callbacks/cashfree/'),
      'order_meta.notify_url',
    );
    expectTrue(
      typeof body.order_expiry_time === 'string' && !Number.isNaN(Date.parse(body.order_expiry_time)),
      'order_expiry_time',
    );
    const orderNo = body.order_id as string;
    if (this.orders.has(orderNo)) {
      return { status: 409, body: { message: 'order with same id is already present', code: 'order_already_exists' } };
    }
    const amount = Number(literal![1]);
    this.counter += 1;
    const order: CfOrder = { orderNo, amount, payments: [], sessionId: `session_mock${this.counter}` };
    this.orders.set(orderNo, order);
    if (this.loseNextCreateAnswer) {
      // Cashfree created the order, but the answer never reached us.
      this.loseNextCreateAnswer = false;
      throw new ProviderError('timeout');
    }
    return { status: 200, body: this.orderBody(order, this.createAmountDelta) };
  }

  private orderBody(order: CfOrder, amountDelta = 0): Record<string, unknown> {
    return {
      cf_order_id: order.sessionId,
      order_id: order.orderNo,
      entity: 'order',
      order_currency: 'INR',
      order_amount: order.amount + amountDelta,
      order_status: 'ACTIVE',
      payment_session_id: order.sessionId,
    };
  }

  private getOrder(orderNo: string): ProviderHttpResponse {
    const order = this.orders.get(orderNo);
    if (!order) return { status: 404, body: { message: 'order not found', code: 'order_not_found' } };
    return { status: 200, body: this.orderBody(order) };
  }

  private orderPayments(orderNo: string): ProviderHttpResponse {
    const order = this.orders.get(orderNo);
    if (!order) return { status: 404, body: { message: 'order not found', code: 'order_not_found' } };
    return { status: 200, body: order.payments };
  }

  private createRefund(orderNo: string, text: string): ProviderHttpResponse {
    expectTrue(/"refund_amount":(\d+\.\d{2}),/.test(text), 'refund_amount written as a two-decimal number');
    const body = JSON.parse(text) as Record<string, unknown>;
    expectTrue(
      typeof body.refund_id === 'string' && /^[A-Za-z0-9]{3,40}$/.test(body.refund_id),
      'refund_id (3-40 alphanumeric)',
    );
    expectTrue(body.refund_speed === 'STANDARD', 'refund_speed');
    const order = this.orders.get(orderNo);
    const fail = (status: number, message: string): ProviderHttpResponse => ({
      status,
      body: { message, code: 'refund_failed', type: 'invalid_request_error' },
    });
    if (!order || !order.payments.some((p) => p.payment_status === 'SUCCESS')) return fail(400, 'order not paid');
    if (this.refunds.some((r) => r.order_id === orderNo && r.refund_id === body.refund_id)) {
      return fail(409, 'refund id already exists');
    }
    const amount = Number(/"refund_amount":(\d+\.\d{2}),/.exec(text)![1]);
    const refunded = this.refunds.filter((r) => r.order_id === orderNo).reduce((sum, r) => sum + r.refund_amount, 0);
    if (amount + refunded > order.amount) return fail(400, 'refund amount is more than the order amount');
    this.counter += 1;
    const refund: CfRefund = {
      cf_refund_id: String(this.counter),
      refund_id: String(body.refund_id),
      order_id: orderNo,
      refund_amount: amount,
      refund_status: 'PENDING',
    };
    this.refunds.push(refund);
    return { status: 200, body: { ...refund, entity: 'refund', refund_currency: 'INR' } };
  }

  private getRefund(orderNo: string, refundId: string): ProviderHttpResponse {
    const refund = this.refunds.find((r) => r.order_id === orderNo && r.refund_id === refundId);
    if (!refund) return { status: 404, body: { message: 'refund not found', code: 'refund_not_found' } };
    return { status: 200, body: { ...refund, entity: 'refund', refund_currency: 'INR' } };
  }
}

function expectTrue(condition: boolean, what: string): void {
  if (!condition) throw new Error(`Cashfree mock: request is missing or has a wrong ${what}`);
}
