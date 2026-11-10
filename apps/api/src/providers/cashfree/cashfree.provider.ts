/**
 * Cashfree Payment Gateway: Create Order + JS SDK checkout + signed webhooks.
 *
 * Official docs (read on 2026-11-10; re-check before changing anything here):
 *  - Create Order:               https://www.cashfree.com/docs/api-reference/payments/latest/orders/create-order
 *  - Hosted web checkout (JS SDK): https://www.cashfree.com/docs/payments/online/web/redirect
 *  - Get Payments for an Order:  https://www.cashfree.com/docs/api-reference/payments/latest/payments/get-payments-for-an-order
 *  - Webhooks + signature:       https://www.cashfree.com/docs/payments/online/webhooks/overview ,
 *                                https://www.cashfree.com/docs/api-reference/payments/latest/payments/webhooks
 *  - Refunds:                    https://www.cashfree.com/docs/api-reference/payments/latest/refunds/create-refund ,
 *                                https://www.cashfree.com/docs/api-reference/payments/latest/refunds/get-refund
 *
 * Facts taken from those pages:
 *  - Hosts: https://sandbox.cashfree.com/pg (test) and https://api.cashfree.com/pg (production). Every call sends
 *    x-client-id, x-client-secret and x-api-version (2026-01-01, the version those pages default to).
 *  - Amounts are JSON NUMBERS in rupees ("order_amount": 10.15). We never do float arithmetic on money: the request
 *    body is written with the exact two-decimal text from paiseToRupees, and numbers read back are accepted only if
 *    they have at most two decimals, then converted through rupeesToPaise.
 *  - Create Order takes our `order_id` (3-45 chars, alphanumeric, _ and -) and returns `payment_session_id`.
 *    `order_meta.return_url` is where the customer lands after paying and `order_meta.notify_url` is the webhook
 *    URL for that order (we send the account's callback URL). `order_expiry_time` ends the checkout.
 *  - There is NO redirect or form for orders: the browser must load Cashfree's script and call
 *    `cashfree.checkout({ paymentSessionId })` (the merchant's domain must be whitelisted in the Cashfree dashboard).
 *    The browser therefore gets `{ type: 'cashfree_sdk', mode, payment_session_id }`.
 *  - GET /orders/{order_id}/payments returns an array. payment_status is SUCCESS | NOT_ATTEMPTED | FAILED |
 *    USER_DROPPED | VOID | CANCELLED | PENDING. payment_completion_time is "the time the payment reaches its terminal
 *    state" (ISO 8601 with offset); we use it as the payment time. `bank_reference` is "issuing bank's transaction
 *    reference", not documented as a UTR, so no UTR is stored.
 *  - Webhook: headers x-webhook-timestamp and x-webhook-signature, where signature =
 *    base64(HMAC-SHA256(client_secret, timestamp + RAW body)). Payment events have type PAYMENT_SUCCESS_WEBHOOK etc.
 *    and data.order.order_id is OUR order id. Cashfree retries for hours, so the timestamp is not used to reject
 *    late deliveries: the status API call decides, which makes a replay harmless.
 *  - There is no browser callback to us: the customer comes back to the pay page, which polls our status.
 *  - Refund: POST /orders/{order_id}/refunds with refund_amount (rupees number), refund_id (3-40 chars, our refund id
 *    without hyphens) and refund_speed STANDARD; GET /orders/{order_id}/refunds/{refund_id} reads it back.
 *    refund_status is SUCCESS | PENDING | PENDING_APPROVAL | CANCELLED | ONHOLD | REJECTED.
 *  - customer_details.customer_phone appears in every example. We send only an opaque customer_id and the phone
 *    when the merchant gave one; if Cashfree insists on a phone, order creation fails with a 502 until the merchant
 *    passes customer_mobile (to be confirmed against a real sandbox account).
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { paiseToRupees, rupeesToPaise } from '@upi/shared';
import type {
  CallbackResult,
  CheckoutSession,
  PaymentProvider,
  ProviderAccount,
  ProviderEvidence,
  ProviderOrder,
  ProviderRefundRequest,
  ProviderRefundResult,
} from '../payment-provider';
import { ProviderRegistry } from '../payment-provider';
import { ProviderError, describeError } from '../provider-error';
import { ProviderHttpClient, type ProviderHttpResponse } from '../provider-http.client';

const SANDBOX_BASE = 'https://sandbox.cashfree.com/pg';
const PRODUCTION_BASE = 'https://api.cashfree.com/pg';
export const CASHFREE_API_VERSION = '2026-01-01';
const SUCCESS_EVENT = 'PAYMENT_SUCCESS_WEBHOOK';

interface CashfreeCredentials {
  client_id: string;
  client_secret: string;
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const asString = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);
const isOk = (res: ProviderHttpResponse): boolean => res.status >= 200 && res.status < 300;
/** Cashfree ids come as strings, but numbers appear in some answers. */
const asId = (value: unknown): string | undefined =>
  typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : asString(value);

/**
 * A rupee amount read from a JSON number, as paise. Only numbers with at most two decimals are accepted, so no
 * rounding ever decides an amount. Anything else is null.
 */
export function rupeesNumberToPaise(value: unknown): bigint | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1e12) return null;
  const text = value.toFixed(2);
  if (Number(text) !== value) return null;
  return rupeesToPaise(text);
}

/** An ISO 8601 time with an explicit offset (as Cashfree prints them) to a Date, or null. */
export function parseCashfreeTime(value: unknown): Date | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(value)) {
    return null;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function signatureMatches(expected: string, received: string | undefined): boolean {
  if (!received) return false;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(received.trim(), 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Only these fields of a payment are kept (no UPI id, bank account, customer details). */
function paymentSummary(payment: Json): Json {
  return {
    cf_payment_id: payment.cf_payment_id,
    order_id: payment.order_id,
    payment_status: payment.payment_status,
    payment_amount: payment.payment_amount,
    payment_currency: payment.payment_currency,
    payment_group: payment.payment_group,
    is_captured: payment.is_captured,
    payment_time: payment.payment_time,
    payment_completion_time: payment.payment_completion_time,
  };
}

@Injectable()
export class CashfreeProvider implements PaymentProvider, OnModuleInit {
  readonly provider = 'CASHFREE' as const;
  /** Create Order needs a unique order_id, and one Cashfree order lasts until our order expires: no second session. */
  readonly allowsNewSession = false;
  private readonly logger = new Logger(CashfreeProvider.name);

  constructor(
    private readonly http: ProviderHttpClient,
    private readonly registry: ProviderRegistry,
    private readonly config: ConfigService,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  // ── Create order ───────────────────────────────────────────────────────────
  async createCheckout(order: ProviderOrder, account: ProviderAccount): Promise<CheckoutSession> {
    const c = this.credentials(account);
    if (order.amountPaise <= 0n) throw new ProviderError('invalid_response');

    const customer: Json = { customer_id: `CUST_${order.orderNo}` }; // an opaque id
    if (order.customer.mobile) customer.customer_phone = order.customer.mobile;
    const rest = {
      order_id: order.orderNo,
      order_currency: 'INR',
      customer_details: customer,
      order_meta: { return_url: order.returnUrl, notify_url: account.callbackUrl },
      order_expiry_time: order.expiresAt.toISOString(),
    };
    // order_amount is a JSON number: write the exact text instead of passing money through a float.
    const body = `{"order_amount":${paiseToRupees(order.amountPaise)},${JSON.stringify(rest).slice(1)}`;

    // One attempt only: a retry could create a second payment session.
    const res = await this.call('POST', '/orders', c, account, body);
    let created: Json;
    if (isOk(res) && isObject(res.body)) {
      created = res.body;
    } else if (res.status >= 400 && res.status < 500) {
      // A 4xx may mean "this order id already exists": an earlier attempt created it but its answer never reached us
      // (timeout). Read that order back instead of leaving the customer unable to pay. It is checked like a new one.
      const existing = await this.call('GET', `/orders/${encodeURIComponent(order.orderNo)}`, c, account);
      if (!isOk(existing) || !isObject(existing.body) || existing.body.order_status !== 'ACTIVE') {
        throw new ProviderError('http', res.status);
      }
      created = existing.body;
    } else {
      throw new ProviderError(isOk(res) ? 'invalid_response' : 'http', res.status);
    }
    const sessionId = asString(created.payment_session_id);
    // The Cashfree order must be exactly what we asked for.
    if (
      !sessionId ||
      created.order_id !== order.orderNo ||
      rupeesNumberToPaise(created.order_amount) !== order.amountPaise ||
      created.order_currency !== 'INR'
    ) {
      throw new ProviderError('invalid_response');
    }

    return {
      browser: {
        type: 'cashfree_sdk',
        mode: account.testMode ? 'sandbox' : 'production',
        payment_session_id: sessionId,
      },
      internal: {},
      validUntil: null,
    };
  }

  // ── Payment status ─────────────────────────────────────────────────────────
  async checkStatus(order: ProviderOrder, account: ProviderAccount): Promise<ProviderEvidence> {
    try {
      const c = this.credentials(account);
      const res = await this.call('GET', `/orders/${encodeURIComponent(order.orderNo)}/payments`, c, account);
      if (!isOk(res) || !Array.isArray(res.body)) return this.pending(order, { httpStatus: res.status });
      return this.evidenceFromPayments(order, res.body);
    } catch (error) {
      this.logger.warn(`Status check failed for ${order.orderNo}: ${describeError(error)}`);
      return this.pending(order, { error: error instanceof ProviderError ? error.kind : 'error' });
    }
  }

  private evidenceFromPayments(order: ProviderOrder, items: unknown[]): ProviderEvidence {
    // Only successful, captured payments of OUR order count. A failed or dropped attempt never ends the order.
    const succeeded = items.filter(
      (item): item is Json =>
        isObject(item) &&
        item.order_id === order.orderNo &&
        item.payment_status === 'SUCCESS' &&
        item.is_captured !== false,
    );
    if (succeeded.length === 0) {
      return this.pending(order, { payments: items.filter(isObject).map(paymentSummary) });
    }
    // A payment without a readable completion time can never be accepted, so it must not shadow one that can.
    const timed = succeeded.filter((p) => parseCashfreeTime(p.payment_completion_time) !== null);
    const pool = timed.length > 0 ? timed : succeeded;
    // Oldest first, so the answer does not depend on listing order; prefer the payment with the right amount.
    const time = (p: Json) => parseCashfreeTime(p.payment_completion_time)?.getTime() ?? 0;
    pool.sort((a, b) => time(a) - time(b));
    const payment = pool.find((p) => rupeesNumberToPaise(p.payment_amount) === order.amountPaise) ?? pool[0];

    const main = this.paidEvidence(order, payment);
    if (!main) return this.pending(order, { mismatch: 'payment_fields' });
    // Further successful payments of the same order are handed over too, so a double payment gets flagged.
    const others = pool
      .filter((p) => p !== payment)
      .map((p) => this.paidEvidence(order, p))
      .filter((e): e is ProviderEvidence => e !== null);
    return others.length > 0 ? { ...main, others } : main;
  }

  private paidEvidence(order: ProviderOrder, payment: Json): ProviderEvidence | null {
    const amount = rupeesNumberToPaise(payment.payment_amount);
    const id = asId(payment.cf_payment_id);
    const currency = asString(payment.payment_currency);
    if (amount === null || !id || !currency) return null;
    return {
      status: 'paid',
      orderNo: order.orderNo,
      amountPaise: amount,
      currency,
      providerTxnId: id,
      occurredAt: parseCashfreeTime(payment.payment_completion_time),
      raw: paymentSummary(payment),
    };
  }

  private pending(order: ProviderOrder, raw: unknown): ProviderEvidence {
    return {
      status: 'pending',
      orderNo: order.orderNo,
      amountPaise: order.amountPaise,
      currency: 'INR',
      providerTxnId: '',
      occurredAt: null,
      raw,
    };
  }

  // ── Webhook ────────────────────────────────────────────────────────────────
  verifyCallback(
    rawBody: Buffer,
    headers: Record<string, string | undefined>,
    account: ProviderAccount,
  ): CallbackResult {
    const rejected: CallbackResult = { authentic: false, orderNo: null };
    const secret = (account.credentials as Partial<CashfreeCredentials>).client_secret;
    const timestamp = headers['x-webhook-timestamp'];
    if (!secret || !timestamp || !headers['x-webhook-signature']) return rejected;

    // The signature covers the timestamp and the raw bytes: never parse before checking.
    const expected = createHmac('sha256', secret).update(timestamp).update(rawBody).digest('base64');
    if (!signatureMatches(expected, headers['x-webhook-signature'])) return rejected;

    // Authentic. Only a "payment succeeded" event names an order; the status API still decides.
    let event: unknown;
    try {
      event = JSON.parse(rawBody.toString('utf8'));
    } catch {
      return { authentic: true, orderNo: null };
    }
    if (!isObject(event) || event.type !== SUCCESS_EVENT) return { authentic: true, orderNo: null };
    const data = isObject(event.data) ? event.data : {};
    const orderId = isObject(data.order) ? asString(data.order.order_id) : undefined;
    return { authentic: true, orderNo: orderId ?? null };
  }

  // ── Refunds ────────────────────────────────────────────────────────────────
  async refund(
    order: ProviderOrder,
    refund: ProviderRefundRequest,
    account: ProviderAccount,
  ): Promise<ProviderRefundResult> {
    const c = this.credentials(account);
    if (refund.amountPaise <= 0n) throw new ProviderError('invalid_response');
    const refundId = this.refundId(refund);
    const body =
      `{"refund_amount":${paiseToRupees(refund.amountPaise)},` +
      `${JSON.stringify({ refund_id: refundId, refund_speed: 'STANDARD' }).slice(1)}`;

    const res = await this.call('POST', `/orders/${encodeURIComponent(order.orderNo)}/refunds`, c, account, body);
    if (!isOk(res)) {
      // A 4xx may only mean "this refund id already exists". Look it up before giving up.
      if (res.status >= 400 && res.status < 500) {
        const existing = await this.findRefund(order, refundId, c, account);
        if (existing) return this.refundResult(existing, order, refundId, refund.amountPaise);
      }
      throw new ProviderError('http', res.status);
    }
    const created = Array.isArray(res.body) ? res.body.find(isObject) : res.body;
    if (!isObject(created)) throw new ProviderError('invalid_response');
    return this.refundResult(created, order, refundId, refund.amountPaise);
  }

  async checkRefund(
    order: ProviderOrder,
    refund: ProviderRefundRequest,
    account: ProviderAccount,
  ): Promise<ProviderRefundResult> {
    const c = this.credentials(account);
    const refundId = this.refundId(refund);
    const found = await this.findRefund(order, refundId, c, account);
    // Not found only says Cashfree has no such refund (yet).
    if (!found) return { status: 'pending', notFound: true, providerRefundId: null, raw: { found: false } };
    return this.refundResult(found, order, refundId, refund.amountPaise);
  }

  /** Cashfree's refund_id: 3-40 alphanumeric characters; our refund id without hyphens. */
  private refundId(refund: ProviderRefundRequest): string {
    return refund.id.replace(/-/g, '');
  }

  /** The refund with this id, or null when Cashfree answers 404. Any other failure throws. */
  private async findRefund(
    order: ProviderOrder,
    refundId: string,
    c: CashfreeCredentials,
    account: ProviderAccount,
  ): Promise<Json | null> {
    const res = await this.call(
      'GET',
      `/orders/${encodeURIComponent(order.orderNo)}/refunds/${encodeURIComponent(refundId)}`,
      c,
      account,
    );
    if (res.status === 404) return null; // only "not found" means Cashfree has no such refund; 401/403/429 are errors
    if (!isOk(res) || !isObject(res.body)) throw new ProviderError(isOk(res) ? 'invalid_response' : 'http', res.status);
    return res.body;
  }

  private refundResult(
    body: Json,
    order: ProviderOrder,
    refundId: string,
    expectedPaise: bigint,
  ): ProviderRefundResult {
    // The refund must be the one we asked for: same order, same refund id, same amount.
    if (
      body.order_id !== order.orderNo ||
      body.refund_id !== refundId ||
      rupeesNumberToPaise(body.refund_amount) !== expectedPaise
    ) {
      throw new ProviderError('invalid_response');
    }
    const status = body.refund_status;
    return {
      status:
        status === 'SUCCESS' ? 'processed' : status === 'CANCELLED' || status === 'REJECTED' ? 'failed' : 'pending',
      providerRefundId: asId(body.cf_refund_id) ?? null,
      raw: { refund_status: status },
    };
  }

  // ── HTTP and credentials ───────────────────────────────────────────────────
  private call(
    method: 'GET' | 'POST',
    path: string,
    c: CashfreeCredentials,
    account: ProviderAccount,
    body?: string,
  ): Promise<ProviderHttpResponse> {
    return this.http.send({
      method,
      url: `${this.base(account)}${path}`,
      headers: {
        'x-client-id': c.client_id,
        'x-client-secret': c.client_secret,
        'x-api-version': CASHFREE_API_VERSION,
        'Content-Type': 'application/json',
      },
      body,
    });
  }

  private credentials(account: ProviderAccount): CashfreeCredentials {
    const c = account.credentials as Partial<CashfreeCredentials>;
    if (!c.client_id || !c.client_secret) throw new ProviderError('invalid_response');
    return { client_id: c.client_id, client_secret: c.client_secret };
  }

  private base(account: ProviderAccount): string {
    // Test-only override so tests can point at a mock server. Ignored unless NODE_ENV is exactly "test".
    const override = this.config.get<string>('CASHFREE_API_BASE_URL');
    if (override && this.config.get('NODE_ENV') === 'test') return override.replace(/\/$/, '');
    return account.testMode ? SANDBOX_BASE : PRODUCTION_BASE;
  }
}
