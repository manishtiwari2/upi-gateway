/**
 * Razorpay: Orders API + Hosted Checkout (browser form POST) + webhooks.
 *
 * Official docs (read on 2026-11-10; re-check before changing anything here):
 *  - Authentication (Basic auth):  https://razorpay.com/docs/api/authentication/
 *  - Create Order:                 https://razorpay.com/docs/api/orders/create/
 *  - Hosted Checkout:              https://razorpay.com/docs/payments/payment-gateway/web-integration/hosted/build-integration/
 *  - Standard Checkout (signature, payment capture): https://razorpay.com/docs/payments/payment-gateway/web-integration/standard/build-integration/
 *  - Fetch Payments for an Order:  https://razorpay.com/docs/api/orders/fetch-payments/
 *  - Webhook validation:           https://razorpay.com/docs/webhooks/validate-test/
 *  - Payment webhook payloads:     https://razorpay.com/docs/webhooks/payloads/payments/
 *  - Refunds (idempotent create):  https://razorpay.com/docs/api/refunds/create-normal/ , https://razorpay.com/docs/api/refunds/
 *
 * Facts taken from those pages:
 *  - One host (api.razorpay.com). Test and live mode are chosen by the API key pair, not by host.
 *  - Amounts are integers in paise. Create Order takes `receipt` (we send our order number); the answer has the
 *    Razorpay order id (`order_...`), which we keep in `CheckoutSession.internal.razorpay_order_id`.
 *  - Hosted Checkout is a form POST to /v1/checkout/embedded. On success the customer's BROWSER posts
 *    razorpay_payment_id, razorpay_order_id, razorpay_signature to `callback_url`. The signature is
 *    HMAC-SHA256(key_secret, `${order_id}|${payment_id}`) as hex.
 *  - Webhooks post JSON with `X-Razorpay-Signature` = HMAC-SHA256(webhook_secret, RAW body) as hex. The payment
 *    events name the Razorpay order id (payload.payment.entity.order_id), not ours.
 *  - Payment status is created | authorized | captured | refunded | failed. A payment is settled only when it is
 *    `captured`; "authorized" payments are auto-refunded by Razorpay unless captured. We do not call the capture
 *    API: the merchant must switch on auto-capture in the Razorpay dashboard (documented as the recommended way).
 *    Until then an authorized payment simply stays pending here.
 *  - `created_at` on a payment is epoch seconds. `acquirer_data.rrn` is not documented as a UTR, so no UTR is stored.
 *  - Refund: POST /v1/payments/:id/refund. `receipt` is the idempotency key (a repeat gives 400), so we send our
 *    refund id as `receipt` and look the refund up with GET /v1/payments/:id/refunds after any 400.
 *  - Failed-payment callbacks are not signed in the docs, so they are not trusted and not acted on.
 *  - No customer data is sent: the checkout form is returned by a public endpoint, so there is no `prefill`. The docs
 *    list prefill email/contact as "mandatory" on the Hosted Checkout page but optional on Standard Checkout; if
 *    Razorpay rejects the form without them, that must be revisited with the product owner.
 *  - Razorpay has no separate sandbox host, so the key pair decides test vs live. Keys named `rzp_live_...` are refused
 *    on a test-mode account and `rzp_test_...` on a live one (otherwise a test card could "pay" a live order). That
 *    key naming is NOT stated in the docs pages above; keys without either prefix are not checked.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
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

const API_BASE = 'https://api.razorpay.com';
/** The key under which the Razorpay order id is saved in `CheckoutSession.internal`. */
export const RAZORPAY_ORDER_KEY = 'razorpay_order_id';
/** Webhook events that say "a payment for this order was captured". Everything else is acknowledged and ignored. */
const PAID_EVENTS = new Set(['payment.captured', 'order.paid']);
const MAX_NAME_LENGTH = 100;

interface RazorpayCredentials {
  key_id: string;
  key_secret: string;
  webhook_secret: string;
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const asString = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);
const isOk = (res: ProviderHttpResponse): boolean => res.status >= 200 && res.status < 300;

function hmacHex(secret: string, message: string | Buffer): string {
  return createHmac('sha256', secret).update(message).digest('hex');
}

/** Constant-time comparison of two hex signatures. */
function signatureMatches(expected: string, received: string | undefined): boolean {
  if (!received) return false;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(received.trim().toLowerCase(), 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Epoch seconds to a Date, or null. */
function fromEpochSeconds(value: unknown): Date | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  return new Date(value * 1000);
}

/** A whole, non-negative paise amount as bigint, or null when the provider sent anything else. */
function toPaise(value: unknown): bigint | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? BigInt(value) : null;
}

/** Only these fields of a payment are kept (no VPA, email or phone). */
function paymentSummary(payment: Json): Json {
  return {
    id: payment.id,
    order_id: payment.order_id,
    status: payment.status,
    captured: payment.captured,
    amount: payment.amount,
    currency: payment.currency,
    method: payment.method,
    created_at: payment.created_at,
  };
}

@Injectable()
export class RazorpayProvider implements PaymentProvider, OnModuleInit {
  readonly provider = 'RAZORPAY' as const;
  /**
   * A Razorpay order does not expire, so one session serves the whole life of our order. A second Razorpay order
   * would hide a payment made on the first one from the status check, so a replacement is never created.
   */
  readonly allowsNewSession = false;
  private readonly logger = new Logger(RazorpayProvider.name);

  constructor(
    private readonly http: ProviderHttpClient,
    private readonly registry: ProviderRegistry,
    private readonly config: ConfigService,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  // ── Create order + hosted checkout form ────────────────────────────────────
  async createCheckout(order: ProviderOrder, account: ProviderAccount): Promise<CheckoutSession> {
    const c = this.credentials(account);
    if (order.amountPaise <= 0n || order.amountPaise > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new ProviderError('invalid_response');
    }
    const amount = Number(order.amountPaise);

    // One attempt only: a retry could create a second Razorpay order.
    const res = await this.call('POST', '/v1/orders', c, {
      amount,
      currency: 'INR',
      receipt: order.orderNo,
      notes: { order_no: order.orderNo },
    });
    if (!isOk(res) || !isObject(res.body)) throw new ProviderError(isOk(res) ? 'invalid_response' : 'http', res.status);
    const razorpayOrderId = asString(res.body.id);
    // The new Razorpay order must be exactly what we asked for.
    if (!razorpayOrderId || res.body.amount !== amount || res.body.currency !== 'INR') {
      throw new ProviderError('invalid_response');
    }

    const fields: Record<string, string> = {
      key_id: c.key_id,
      order_id: razorpayOrderId,
      amount: String(amount),
      currency: 'INR',
      name: (order.merchantName ?? 'Payment').slice(0, MAX_NAME_LENGTH),
      description: `Order ${order.orderNo}`,
      callback_url: account.callbackUrl,
      cancel_url: order.returnUrl,
    };
    // No `prefill[...]`: this form is returned by the PUBLIC start endpoint, which must not expose customer data.
    // The customer types their own details on Razorpay's page.

    return {
      browser: { type: 'form', action: `${this.base()}/v1/checkout/embedded`, method: 'POST', fields },
      internal: { [RAZORPAY_ORDER_KEY]: razorpayOrderId },
      validUntil: null,
    };
  }

  // ── Payment status ─────────────────────────────────────────────────────────
  async checkStatus(order: ProviderOrder, account: ProviderAccount): Promise<ProviderEvidence> {
    const razorpayOrderId = order.internal[RAZORPAY_ORDER_KEY];
    if (!razorpayOrderId) return this.pending(order, { reason: 'no_razorpay_order' });
    try {
      const c = this.credentials(account);
      const res = await this.call('GET', `/v1/orders/${encodeURIComponent(razorpayOrderId)}/payments`, c);
      if (!isOk(res) || !isObject(res.body) || !Array.isArray(res.body.items)) {
        return this.pending(order, { httpStatus: res.status });
      }
      return this.evidenceFromPayments(order, razorpayOrderId, res.body.items);
    } catch (error) {
      this.logger.warn(`Status check failed for ${order.orderNo}: ${describeError(error)}`);
      return this.pending(order, { error: error instanceof ProviderError ? error.kind : 'error' });
    }
  }

  private evidenceFromPayments(order: ProviderOrder, razorpayOrderId: string, items: unknown[]): ProviderEvidence {
    // Only captured payments of OUR Razorpay order count. A failed or authorized attempt never ends the order:
    // the customer can retry on the same checkout.
    const captured = items.filter(
      (item): item is Json =>
        isObject(item) && item.order_id === razorpayOrderId && item.status === 'captured' && item.captured === true,
    );
    if (captured.length === 0) {
      return this.pending(order, { payments: items.filter(isObject).map(paymentSummary) });
    }
    // Oldest first, so the answer does not depend on the order Razorpay lists them in. Prefer the payment that matches
    // the amount; if none does, hand over the first so the mismatch is rejected and logged.
    captured.sort((a, b) => (Number(a.created_at) || 0) - (Number(b.created_at) || 0));
    const payment = captured.find((p) => toPaise(p.amount) === order.amountPaise) ?? captured[0];

    const main = this.paidEvidence(order, payment);
    if (!main) return this.pending(order, { mismatch: 'payment_fields' });
    // Further captured payments of the same order are handed over too, so a double payment gets flagged.
    const others = captured
      .filter((p) => p !== payment)
      .map((p) => this.paidEvidence(order, p))
      .filter((e): e is ProviderEvidence => e !== null);
    return others.length > 0 ? { ...main, others } : main;
  }

  private paidEvidence(order: ProviderOrder, payment: Json): ProviderEvidence | null {
    const amount = toPaise(payment.amount);
    const id = asString(payment.id);
    const currency = asString(payment.currency);
    if (amount === null || !id || !currency) return null;
    return {
      status: 'paid',
      orderNo: order.orderNo,
      amountPaise: amount,
      currency,
      providerTxnId: id,
      occurredAt: fromEpochSeconds(payment.created_at),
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

  // ── Callbacks: webhook (JSON) and the customer's browser (form) ────────────
  verifyCallback(
    rawBody: Buffer,
    headers: Record<string, string | undefined>,
    account: ProviderAccount,
  ): CallbackResult {
    const rejected: CallbackResult = { authentic: false, orderNo: null };
    const c = account.credentials as Partial<RazorpayCredentials>;

    const webhookSignature = headers['x-razorpay-signature'];
    if (webhookSignature !== undefined) {
      if (!c.webhook_secret) return rejected;
      // The signature covers the raw bytes: never parse before checking.
      if (!signatureMatches(hmacHex(c.webhook_secret, rawBody), webhookSignature)) return rejected;
      return this.webhookResult(rawBody);
    }

    if (!c.key_secret) return rejected;
    const form = new URLSearchParams(rawBody.toString('utf8'));
    const razorpayOrderId = form.get('razorpay_order_id');
    const paymentId = form.get('razorpay_payment_id');
    const signature = form.get('razorpay_signature');
    if (!razorpayOrderId || !paymentId || !signature) return rejected;
    if (!signatureMatches(hmacHex(c.key_secret, `${razorpayOrderId}|${paymentId}`), signature)) return rejected;
    // The browser's claims only point at an order; the payment itself is confirmed with the status API.
    return {
      authentic: true,
      orderNo: null,
      internalRef: { key: RAZORPAY_ORDER_KEY, value: razorpayOrderId },
      browserRedirect: true,
    };
  }

  /** The webhook is authentic. It names an order only for "payment captured" events. */
  private webhookResult(rawBody: Buffer): CallbackResult {
    const authenticOnly: CallbackResult = { authentic: true, orderNo: null };
    let event: unknown;
    try {
      event = JSON.parse(rawBody.toString('utf8'));
    } catch {
      return authenticOnly;
    }
    if (!isObject(event) || typeof event.event !== 'string' || !PAID_EVENTS.has(event.event)) return authenticOnly;
    const payload = isObject(event.payload) ? event.payload : {};
    const payment = isObject(payload.payment) && isObject(payload.payment.entity) ? payload.payment.entity : {};
    const razorpayOrderId = asString(payment.order_id);
    return razorpayOrderId
      ? { authentic: true, orderNo: null, internalRef: { key: RAZORPAY_ORDER_KEY, value: razorpayOrderId } }
      : authenticOnly;
  }

  // ── Refunds ────────────────────────────────────────────────────────────────
  async refund(
    order: ProviderOrder,
    refund: ProviderRefundRequest,
    account: ProviderAccount,
  ): Promise<ProviderRefundResult> {
    const c = this.credentials(account);
    if (!order.providerTxnId) throw new ProviderError('invalid_response'); // Razorpay refunds need the payment id
    if (refund.amountPaise <= 0n || refund.amountPaise > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new ProviderError('invalid_response');
    }
    const amount = Number(refund.amountPaise);

    const res = await this.call('POST', `/v1/payments/${encodeURIComponent(order.providerTxnId)}/refund`, c, {
      amount,
      speed: 'normal',
      receipt: refund.id, // idempotency key: a repeat is rejected with 400
      notes: { order_no: order.orderNo },
    });
    if (!isOk(res)) {
      // A 400 may only mean "this refund already exists" (same receipt). Look it up before giving up.
      if (res.status === 400) {
        const existing = await this.findRefund(order.providerTxnId, refund, c);
        if (existing) return this.refundResult(existing, order.providerTxnId, amount);
      }
      throw new ProviderError('http', res.status);
    }
    if (!isObject(res.body)) throw new ProviderError('invalid_response');
    return this.refundResult(res.body, order.providerTxnId, amount);
  }

  async checkRefund(
    order: ProviderOrder,
    refund: ProviderRefundRequest,
    account: ProviderAccount,
  ): Promise<ProviderRefundResult> {
    const c = this.credentials(account);
    if (!order.providerTxnId) throw new ProviderError('invalid_response');
    const found = await this.findRefund(order.providerTxnId, refund, c);
    // Not found only says Razorpay has no such refund (yet).
    if (!found) return { status: 'pending', notFound: true, providerRefundId: null, raw: { found: false } };
    return this.refundResult(found, order.providerTxnId, Number(refund.amountPaise));
  }

  /** The refund of this payment that carries our refund id as its receipt, or null. */
  private async findRefund(
    paymentId: string,
    refund: ProviderRefundRequest,
    c: RazorpayCredentials,
  ): Promise<Json | null> {
    const res = await this.call('GET', `/v1/payments/${encodeURIComponent(paymentId)}/refunds`, c);
    if (!isOk(res) || !isObject(res.body) || !Array.isArray(res.body.items)) {
      throw new ProviderError(isOk(res) ? 'invalid_response' : 'http', res.status);
    }
    return res.body.items.find((item): item is Json => isObject(item) && item.receipt === refund.id) ?? null;
  }

  private refundResult(body: Json, paymentId: string, expectedAmount: number): ProviderRefundResult {
    // The refund must be the one we asked for: same payment, same amount.
    if (body.payment_id !== paymentId || body.amount !== expectedAmount) throw new ProviderError('invalid_response');
    const status = body.status;
    return {
      status: status === 'processed' ? 'processed' : status === 'failed' ? 'failed' : 'pending',
      providerRefundId: asString(body.id) ?? null,
      raw: { status, speed_processed: body.speed_processed },
    };
  }

  // ── HTTP and credentials ───────────────────────────────────────────────────
  private call(
    method: 'GET' | 'POST',
    path: string,
    c: RazorpayCredentials,
    body?: Json,
  ): Promise<ProviderHttpResponse> {
    const basic = Buffer.from(`${c.key_id}:${c.key_secret}`, 'utf8').toString('base64');
    return this.http.send({
      method,
      url: `${this.base()}${path}`,
      headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  private credentials(account: ProviderAccount): RazorpayCredentials {
    const c = account.credentials as Partial<RazorpayCredentials>;
    if (!c.key_id || !c.key_secret) throw new ProviderError('invalid_response');
    // Razorpay picks test or live from the key pair, so a key of the wrong mode would let test payments pay live orders.
    const liveKey = c.key_id.startsWith('rzp_live_');
    const testKey = c.key_id.startsWith('rzp_test_');
    if ((liveKey && account.testMode) || (testKey && !account.testMode)) throw new ProviderError('invalid_response');
    return { key_id: c.key_id, key_secret: c.key_secret, webhook_secret: c.webhook_secret ?? '' };
  }

  private base(): string {
    // Test-only override so tests can point at a mock server. Ignored unless NODE_ENV is exactly "test".
    const override = this.config.get<string>('RAZORPAY_API_BASE_URL');
    if (override && this.config.get('NODE_ENV') === 'test') return override.replace(/\/$/, '');
    return API_BASE;
  }
}
