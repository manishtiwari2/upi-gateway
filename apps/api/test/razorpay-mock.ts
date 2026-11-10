import { createHmac } from 'node:crypto';
import { ProviderError } from '../src/providers/provider-error';
import type { ProviderHttpRequest, ProviderHttpResponse } from '../src/providers/provider-http.client';
import { gatewayCredentials } from './helpers';

/**
 * In-memory Razorpay, shaped after the official docs. Every request must carry
 * the right Basic auth and documented fields, so a wrong request fails the
 * test instead of passing silently.
 */
export const RZP_CREDS = gatewayCredentials('razorpay');

const hmac = (secret: string, message: string) => createHmac('sha256', secret).update(message).digest('hex');

/** What Razorpay's hosted checkout posts back to callback_url after a successful payment. */
export function checkoutCallbackForm(
  razorpayOrderId: string,
  paymentId: string,
  overrides: Record<string, string> = {},
  secret = RZP_CREDS.key_secret,
): Record<string, string> {
  return {
    razorpay_payment_id: paymentId,
    razorpay_order_id: razorpayOrderId,
    razorpay_signature: hmac(secret, `${razorpayOrderId}|${paymentId}`),
    ...overrides,
  };
}

/** A webhook body (the exact text that is signed) and its X-Razorpay-Signature. */
export function webhook(
  event: string,
  razorpayOrderId: string | null,
  paymentId: string,
  secret = RZP_CREDS.webhook_secret,
) {
  const entity = { id: paymentId, entity: 'payment', status: 'captured', order_id: razorpayOrderId, captured: true };
  const body = JSON.stringify({
    entity: 'event',
    account_id: 'acc_test',
    event,
    contains: ['payment'],
    payload: { payment: { entity } },
    created_at: Math.floor(Date.now() / 1000),
  });
  return { body, signature: hmac(secret, body) };
}

export interface RzpPayment {
  id: string;
  entity: 'payment';
  amount: number;
  currency: string;
  status: string;
  order_id: string;
  captured: boolean;
  method: string;
  vpa: string;
  email: string;
  contact: string;
  created_at?: number;
  acquirer_data: { rrn: string };
  amount_refunded: number;
}

export interface RzpPayOptions {
  amount?: number;
  currency?: string;
  status?: 'captured' | 'authorized' | 'failed' | 'created' | 'refunded';
  captured?: boolean;
  createdAt?: Date | null; // null = leave it out
  id?: string;
  /** Put the payment on another Razorpay order id (it must not count for ours). */
  onOrder?: string;
}

interface RzpOrder {
  id: string;
  receipt: string;
  amount: number;
  payments: RzpPayment[];
}

interface RzpRefund {
  id: string;
  entity: 'refund';
  amount: number;
  currency: string;
  payment_id: string;
  receipt: string | null;
  status: 'pending' | 'processed' | 'failed';
  speed_processed: string;
  created_at: number;
}

export class RazorpayMock {
  requests: ProviderHttpRequest[] = [];
  orders = new Map<string, RzpOrder>();
  refunds: RzpRefund[] = [];
  /** Added to the amount of the order the mock returns (to prove a wrong answer is rejected). */
  createAmountDelta = 0;
  failNext: { on: string; mode: 'timeout' | 'network' | 'http500' | 'badjson' } | null = null;
  private counter = 0;

  createRequests() {
    return this.requests.filter((r) => r.method === 'POST' && r.url.endsWith('/v1/orders'));
  }
  paymentsRequests() {
    return this.requests.filter(
      (r) => r.method === 'GET' && r.url.includes('/v1/orders/') && r.url.endsWith('/payments'),
    );
  }
  byReceipt(orderNo: string): RzpOrder {
    const found = [...this.orders.values()].find((o) => o.receipt === orderNo);
    if (!found) throw new Error(`mock has no Razorpay order for ${orderNo}`);
    return found;
  }
  /** The customer paid (or failed). Fields not given default to a matching, fresh, captured UPI payment. */
  pay(orderNo: string, options: RzpPayOptions = {}): RzpPayment {
    const order = this.byReceipt(orderNo);
    this.counter += 1;
    const status = options.status ?? 'captured';
    const payment: RzpPayment = {
      id: options.id ?? `pay_mock${this.counter}`,
      entity: 'payment',
      amount: options.amount ?? order.amount,
      currency: options.currency ?? 'INR',
      status,
      order_id: options.onOrder ?? order.id,
      captured: options.captured ?? status === 'captured',
      method: 'upi',
      vpa: 'LEAKCHECK-customer@upi',
      email: 'LEAKCHECK-customer@example.com',
      contact: '+919999999999',
      acquirer_data: { rrn: '267567962619' },
      amount_refunded: 0,
    };
    if (options.createdAt !== null) payment.created_at = Math.floor((options.createdAt ?? new Date()).getTime() / 1000);
    order.payments.push(payment);
    return payment;
  }
  settleRefund(receipt: string, status: RzpRefund['status']) {
    const refund = this.refunds.find((r) => r.receipt === receipt);
    if (!refund) throw new Error(`mock has no refund ${receipt}`);
    refund.status = status;
  }

  async handle(req: ProviderHttpRequest): Promise<ProviderHttpResponse> {
    await Promise.resolve(); // behave like a real network call: failures are rejections, never synchronous throws
    this.requests.push(req);
    const failure = this.failNext && req.url.includes(this.failNext.on) ? this.failNext : null;
    if (failure) {
      this.failNext = null;
      if (failure.mode === 'timeout') throw new ProviderError('timeout');
      if (failure.mode === 'network') throw new ProviderError('network');
      if (failure.mode === 'http500') return { status: 500, body: { error: { code: 'SERVER_ERROR' } } };
      return { status: 200, body: null };
    }

    const url = new URL(req.url);
    expectTrue(url.origin === 'https://api.razorpay.com', 'host');
    const basic = Buffer.from(`${RZP_CREDS.key_id}:${RZP_CREDS.key_secret}`).toString('base64');
    if (req.headers?.Authorization !== `Basic ${basic}`) {
      return { status: 401, body: { error: { code: 'BAD_REQUEST_ERROR', description: 'Authentication failed' } } };
    }
    if (req.method === 'POST') expectTrue(req.headers?.['Content-Type'] === 'application/json', 'JSON content type');
    const body = req.body ? (JSON.parse(req.body) as Record<string, unknown>) : {};

    const path = url.pathname;
    if (req.method === 'POST' && path === '/v1/orders') return this.createOrder(body);
    let m = /^\/v1\/orders\/([^/]+)\/payments$/.exec(path);
    if (req.method === 'GET' && m) return this.orderPayments(m[1]);
    m = /^\/v1\/payments\/([^/]+)\/refund$/.exec(path);
    if (req.method === 'POST' && m) return this.createRefund(m[1], body);
    m = /^\/v1\/payments\/([^/]+)\/refunds$/.exec(path);
    if (req.method === 'GET' && m) return this.listRefunds(m[1]);
    return { status: 404, body: { error: { code: 'BAD_REQUEST_ERROR', description: 'URL not found' } } };
  }

  private createOrder(body: Record<string, unknown>): ProviderHttpResponse {
    expectTrue(Number.isInteger(body.amount) && (body.amount as number) > 0, 'integer paise amount');
    expectTrue(body.currency === 'INR', 'currency');
    expectTrue(typeof body.receipt === 'string' && body.receipt.length <= 40, 'receipt (max 40 chars)');
    expectTrue(typeof body.notes === 'object' && body.notes !== null, 'notes object');
    this.counter += 1;
    const order: RzpOrder = {
      id: `order_mock${this.counter}`,
      receipt: String(body.receipt),
      amount: body.amount as number,
      payments: [],
    };
    this.orders.set(order.id, order);
    return {
      status: 200,
      body: {
        id: order.id,
        entity: 'order',
        amount: order.amount + this.createAmountDelta,
        amount_paid: 0,
        amount_due: order.amount,
        currency: 'INR',
        receipt: order.receipt,
        status: 'created',
        attempts: 0,
        notes: body.notes,
        created_at: Math.floor(Date.now() / 1000),
      },
    };
  }

  private orderPayments(razorpayOrderId: string): ProviderHttpResponse {
    const order = this.orders.get(razorpayOrderId);
    if (!order) {
      return {
        status: 400,
        body: { error: { code: 'BAD_REQUEST_ERROR', description: 'The id provided does not exist' } },
      };
    }
    return { status: 200, body: { entity: 'collection', count: order.payments.length, items: order.payments } };
  }

  private findPayment(paymentId: string): RzpPayment | undefined {
    for (const order of this.orders.values()) {
      const found = order.payments.find((p) => p.id === paymentId);
      if (found) return found;
    }
    return undefined;
  }

  private createRefund(paymentId: string, body: Record<string, unknown>): ProviderHttpResponse {
    expectTrue(Number.isInteger(body.amount), 'integer paise refund amount');
    expectTrue(body.speed === 'normal', 'speed');
    expectTrue(typeof body.receipt === 'string' && body.receipt.length > 0, 'receipt');
    const fail = (description: string): ProviderHttpResponse => ({
      status: 400,
      body: { error: { code: 'BAD_REQUEST_ERROR', description } },
    });
    const payment = this.findPayment(paymentId);
    if (!payment || payment.status !== 'captured')
      return fail('The payment status should be captured for action to be taken.');
    if (this.refunds.some((r) => r.payment_id === paymentId && r.receipt === body.receipt)) {
      return fail('Duplicate receipt found for this refund request.');
    }
    const refunded = this.refunds.filter((r) => r.payment_id === paymentId).reduce((sum, r) => sum + r.amount, 0);
    if ((body.amount as number) + refunded > payment.amount) {
      return fail('The refund amount provided is greater than amount captured');
    }
    this.counter += 1;
    const refund: RzpRefund = {
      id: `rfnd_mock${this.counter}`,
      entity: 'refund',
      amount: body.amount as number,
      currency: 'INR',
      payment_id: paymentId,
      receipt: String(body.receipt),
      status: 'pending',
      speed_processed: 'normal',
      created_at: Math.floor(Date.now() / 1000),
    };
    this.refunds.push(refund);
    return { status: 200, body: refund };
  }

  private listRefunds(paymentId: string): ProviderHttpResponse {
    const items = this.refunds.filter((r) => r.payment_id === paymentId);
    return { status: 200, body: { entity: 'collection', count: items.length, items } };
  }
}

function expectTrue(condition: boolean, what: string): void {
  if (!condition) throw new Error(`Razorpay mock: request is missing or has a wrong ${what}`);
}
