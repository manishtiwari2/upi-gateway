/**
 * PhonePe Payment Gateway: Standard Checkout v2, website integration (API integration).
 *
 * Official docs (read on 2026-11-10; re-check before changing anything here):
 *  - Authorization:   https://developer.phonepe.com/payment-gateway/website-integration/standard-checkout/api-integration/api-reference/authorization
 *  - Create payment:  https://developer.phonepe.com/payment-gateway/website-integration/standard-checkout/api-integration/api-reference/create-payment/initiate-payment
 *  - Order status:    https://developer.phonepe.com/payment-gateway/website-integration/standard-checkout/api-integration/api-reference/order-status
 *  - Refund + status: https://developer.phonepe.com/payment-gateway/website-integration/standard-checkout/api-integration/api-reference/refund
 *  - Webhooks:        https://developer.phonepe.com/payment-gateway/website-integration/standard-checkout/api-integration/api-reference/webhook
 *  - Webhook check (SHA mode example): https://developer.phonepe.com/payment-gateway/backend-sdk/nodejs-be-sdk/api-reference-node-js/webhook-handling
 *  - Sandbox:         https://developer.phonepe.com/payment-gateway/uat-testing-go-live/uat-sandbox
 *
 * Facts taken from those pages:
 *  - Token: POST (form-urlencoded) client_id, client_version, client_secret, grant_type=client_credentials.
 *    Response: access_token, expires_at (epoch SECONDS). Sent as `Authorization: O-Bearer <access_token>`.
 *  - Amounts are in paise (long). Payment/webhook timestamps and expireAt are epoch MILLISECONDS.
 *  - Order and refund states: PENDING | COMPLETED | FAILED. Payment attempts live in `paymentDetails[]`.
 *  - The status response has no currency field; PhonePe amounts are INR paise.
 *  - Webhook (SHA mode): `Authorization` header = SHA-256 hex of "username:password" (the username and
 *    password the merchant set up in the PhonePe dashboard). The HMAC webhook mode is NOT supported:
 *    the docs do not specify its algorithm, so we do not guess it.
 *  - The callback body only tells us WHICH order to look at. We never trust its payment claims: the order
 *    is always confirmed through the order status API.
 */
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { safeEqualHex, sha256Hex } from '../../common/crypto';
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
import { ProviderHttpClient, type ProviderHttpRequest, type ProviderHttpResponse } from '../provider-http.client';

interface Endpoints {
  /** Base for checkout and refund APIs (no trailing slash). */
  api: string;
  /** Token endpoint. */
  auth: string;
  /** Test-only override in use: allows plain http and any redirect host. */
  relaxed: boolean;
}

const SANDBOX: Endpoints = {
  api: 'https://api-preprod.phonepe.com/apis/pg-sandbox',
  auth: 'https://api-preprod.phonepe.com/apis/pg-sandbox/v1/oauth/token',
  relaxed: false,
};
const PRODUCTION: Endpoints = {
  api: 'https://api.phonepe.com/apis/pg',
  auth: 'https://api.phonepe.com/apis/identity-manager/v1/oauth/token',
  relaxed: false,
};

/** PhonePe accepts `expireAfter` from 300 to 3600 seconds. */
const MIN_EXPIRE_SECONDS = 300;
const MAX_EXPIRE_SECONDS = 3600;
/** Refresh the token this long before PhonePe says it expires. */
const TOKEN_SAFETY_MS = 60_000;
/** Used when the token response gives no usable expiry. */
const TOKEN_FALLBACK_MS = 5 * 60_000;

interface PhonePeCredentials {
  client_id: string;
  client_secret: string;
  client_version: string;
  webhook_username: string;
  webhook_password: string;
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const asString = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);

/** Integer paise from a JSON number or a digit string. Anything else is unknown. */
function toPaise(value: unknown): bigint | null {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return BigInt(value);
  if (typeof value === 'string' && /^\d{1,15}$/.test(value)) return BigInt(value);
  return null;
}

@Injectable()
export class PhonePeProvider implements PaymentProvider, OnModuleInit {
  readonly provider = 'PHONEPE_PG' as const;
  /** PhonePe rejects a second order with the same merchantOrderId. */
  readonly allowsNewSession = false;
  private readonly logger = new Logger(PhonePeProvider.name);
  private readonly tokens = new Map<string, { token: string; expiresAtMs: number }>();
  private readonly inflight = new Map<string, Promise<string>>();

  constructor(
    private readonly http: ProviderHttpClient,
    private readonly registry: ProviderRegistry,
    private readonly config: ConfigService,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  // ── Create payment ──────────────────────────────────────────────────────────
  async createCheckout(order: ProviderOrder, account: ProviderAccount): Promise<CheckoutSession> {
    const endpoints = this.endpoints(account);
    const seconds = Math.floor((order.expiresAt.getTime() - Date.now()) / 1000);
    if (order.amountPaise < 100n || order.amountPaise > BigInt(Number.MAX_SAFE_INTEGER))
      throw new ProviderError('invalid_response');
    const body = {
      merchantOrderId: order.orderNo, // max 63 chars; letters and digits are allowed
      amount: Number(order.amountPaise), // paise, minimum 100
      expireAfter: Math.min(MAX_EXPIRE_SECONDS, Math.max(MIN_EXPIRE_SECONDS, seconds)),
      paymentFlow: { type: 'PG_CHECKOUT', merchantUrls: { redirectUrl: order.returnUrl } },
    };

    // One attempt only: a retry could create a second payment session.
    const res = await this.call(account, {
      method: 'POST',
      url: `${endpoints.api}/checkout/v2/pay`,
      body: JSON.stringify(body),
    });
    if (res.status < 200 || res.status >= 300) throw new ProviderError('http', res.status);
    if (!isObject(res.body)) throw new ProviderError('invalid_response');

    const redirectUrl = asString(res.body.redirectUrl);
    if (!redirectUrl || !this.isTrustedRedirect(redirectUrl, endpoints)) throw new ProviderError('invalid_response');
    const orderId = asString(res.body.orderId);
    const expireAt = typeof res.body.expireAt === 'number' ? new Date(res.body.expireAt) : null; // epoch ms

    return {
      browser: { type: 'redirect', url: redirectUrl },
      internal: orderId ? { phonepeOrderId: orderId } : {},
      validUntil: expireAt && !Number.isNaN(expireAt.getTime()) ? expireAt : order.expiresAt,
    };
  }

  // ── Order status ────────────────────────────────────────────────────────────
  async checkStatus(order: ProviderOrder, account: ProviderAccount): Promise<ProviderEvidence> {
    try {
      const endpoints = this.endpoints(account);
      const res = await this.call(account, {
        method: 'GET',
        url: `${endpoints.api}/checkout/v2/order/${encodeURIComponent(order.orderNo)}/status?details=true`,
      });
      // 404 / INVALID_MERCHANT_ORDER_ID: PhonePe does not know the order (yet).
      if (res.status < 200 || res.status >= 300 || !isObject(res.body)) {
        return this.pending(order, { httpStatus: res.status });
      }
      return this.evidenceFromStatus(order, res.body);
    } catch (error) {
      this.logger.warn(`Status check failed for ${order.orderNo}: ${describeError(error)}`);
      return this.pending(order, { error: error instanceof ProviderError ? error.kind : 'error' });
    }
  }

  /** Turns an order status payload into evidence. Anything unexpected stays pending. */
  private evidenceFromStatus(order: ProviderOrder, body: Json): ProviderEvidence {
    const state = asString(body.state);
    if (state === 'FAILED') return { ...this.pending(order, body), status: 'failed' };
    if (state !== 'COMPLETED') return this.pending(order, body);

    // A different order id in the answer means something is wrong: never pay. The status answer may or may
    // not echo our merchantOrderId (the docs do not show it), so only a present, different value blocks.
    const echoed = asString(body.merchantOrderId);
    if (echoed && echoed !== order.orderNo) return this.pending(order, { mismatch: 'merchantOrderId' });
    // PhonePe's own order id was saved when the session was created; the answer must be for that order.
    const savedId = order.internal.phonepeOrderId;
    const answeredId = asString(body.orderId);
    if (savedId && answeredId && savedId !== answeredId) return this.pending(order, { mismatch: 'orderId' });

    const details = Array.isArray(body.paymentDetails) ? body.paymentDetails.filter(isObject) : [];
    const attempt = details.find((d) => d.state === 'COMPLETED');
    if (!attempt) return this.pending(order, body);

    const orderAmount = toPaise(body.amount);
    const attemptAmount = toPaise(attempt.amount);
    const amountPaise = attemptAmount ?? orderAmount;
    // The order total and the completed attempt must agree.
    if (amountPaise === null || (orderAmount !== null && attemptAmount !== null && orderAmount !== attemptAmount)) {
      return this.pending(order, { mismatch: 'amount' });
    }

    const txnId = asString(attempt.transactionId);
    const timestamp = typeof attempt.timestamp === 'number' ? new Date(attempt.timestamp) : null; // epoch ms
    if (!txnId) return this.pending(order, { mismatch: 'transactionId' });

    return {
      status: 'paid',
      orderNo: order.orderNo,
      amountPaise,
      currency: asString(body.currency) ?? 'INR',
      providerTxnId: txnId,
      utr: this.utrOf(attempt),
      occurredAt: timestamp && !Number.isNaN(timestamp.getTime()) ? timestamp : null,
      raw: body,
    };
  }

  private utrOf(attempt: Json): string | undefined {
    const rails: unknown[] = [attempt.rail];
    if (Array.isArray(attempt.splitInstruments)) {
      for (const split of attempt.splitInstruments) if (isObject(split)) rails.push(split.rail);
    }
    for (const rail of rails) {
      const utr = isObject(rail) ? asString(rail.utr) : undefined;
      if (utr && /^[A-Za-z0-9]{6,30}$/.test(utr)) return utr;
    }
    return undefined;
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
    const creds = account.credentials as Partial<PhonePeCredentials>;
    const header = headers['authorization'];
    if (!header || !creds.webhook_username || !creds.webhook_password) return { authentic: false, orderNo: null };

    // SHA mode: Authorization = SHA-256 hex of "username:password" (see the header comment).
    const expected = sha256Hex(`${creds.webhook_username}:${creds.webhook_password}`);
    if (!safeEqualHex(header.trim().toLowerCase(), expected)) return { authentic: false, orderNo: null };

    return { authentic: true, orderNo: this.orderNoFromCallback(rawBody) };
  }

  private orderNoFromCallback(rawBody: Buffer): string | null {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody.toString('utf8'));
    } catch {
      return null;
    }
    if (!isObject(parsed) || !isObject(parsed.payload)) return null;
    const event = asString(parsed.event) ?? asString(parsed.type) ?? '';
    // Refund events name the original order too, but they are handled by refund polling.
    if (/refund/i.test(event)) return null;
    // The page and the SDK page name the field differently, so accept both.
    return asString(parsed.payload.merchantOrderId) ?? asString(parsed.payload.originalMerchantOrderId) ?? null;
  }

  // ── Refunds ────────────────────────────────────────────────────────────────
  async refund(
    order: ProviderOrder,
    refund: ProviderRefundRequest,
    account: ProviderAccount,
  ): Promise<ProviderRefundResult> {
    const endpoints = this.endpoints(account);
    const res = await this.call(account, {
      method: 'POST',
      url: `${endpoints.api}/payments/v2/refund`,
      body: JSON.stringify({
        merchantRefundId: refund.id, // max 63 chars
        originalMerchantOrderId: order.orderNo,
        amount: Number(refund.amountPaise), // paise, minimum 100
      }),
    });
    // 4xx means PhonePe refused the request (nothing was refunded).
    if (res.status >= 400 && res.status < 500)
      return { status: 'failed', providerRefundId: null, raw: this.errorRaw(res) };
    if (res.status < 200 || res.status >= 300 || !isObject(res.body)) throw new ProviderError('http', res.status);
    return this.refundResult(res.body);
  }

  async checkRefund(
    _order: ProviderOrder,
    refund: ProviderRefundRequest,
    account: ProviderAccount,
  ): Promise<ProviderRefundResult> {
    const endpoints = this.endpoints(account);
    const res = await this.call(account, {
      method: 'GET',
      url: `${endpoints.api}/payments/v2/refund/${encodeURIComponent(refund.id)}/status`,
    });
    // Only a 404 says PhonePe has no such refund. An outage, a throttle or a refused token is an error, not "not found".
    if (res.status === 404)
      return { status: 'pending', notFound: true, providerRefundId: null, raw: this.errorRaw(res) };
    if (res.status < 200 || res.status >= 300 || !isObject(res.body)) {
      throw new ProviderError(res.status >= 200 && res.status < 300 ? 'invalid_response' : 'http', res.status);
    }
    return this.refundResult(res.body);
  }

  private refundResult(body: Json): ProviderRefundResult {
    const state = asString(body.state);
    return {
      status: state === 'COMPLETED' ? 'processed' : state === 'FAILED' ? 'failed' : 'pending',
      providerRefundId: asString(body.refundId) ?? null,
      raw: body,
    };
  }

  private errorRaw(res: ProviderHttpResponse) {
    return { httpStatus: res.status, code: isObject(res.body) ? asString(res.body.code) : undefined };
  }

  // ── HTTP, auth and endpoints ───────────────────────────────────────────────
  /** Sends an authorised request. A 401 refreshes the token once (PhonePe rejected it before processing). */
  private async call(
    account: ProviderAccount,
    request: Omit<ProviderHttpRequest, 'headers'>,
  ): Promise<ProviderHttpResponse> {
    const send = async (token: string) =>
      this.http.send({
        ...request,
        headers: { 'Content-Type': 'application/json', Authorization: `O-Bearer ${token}` },
      });

    let res = await send(await this.token(account));
    if (res.status === 401) {
      this.tokens.delete(this.tokenKey(account));
      res = await send(await this.token(account));
    }
    return res;
  }

  private tokenKey(account: ProviderAccount): string {
    const c = this.credentials(account);
    // Hash so the secret itself is not a map key. Changing credentials or mode makes a new key.
    const fingerprint = createHash('sha256')
      .update(`${c.client_id}|${c.client_secret}|${c.client_version}`)
      .digest('hex');
    return `${account.testMode ? 'sandbox' : 'production'}:${fingerprint}`;
  }

  /** Cached access token. Concurrent callers share one token request. */
  private async token(account: ProviderAccount): Promise<string> {
    const key = this.tokenKey(account);
    const cached = this.tokens.get(key);
    if (cached && cached.expiresAtMs - TOKEN_SAFETY_MS > Date.now()) return cached.token;

    const pending = this.inflight.get(key);
    if (pending) return pending;
    const request = this.fetchToken(account, key).finally(() => this.inflight.delete(key));
    this.inflight.set(key, request);
    return request;
  }

  private async fetchToken(account: ProviderAccount, key: string): Promise<string> {
    const c = this.credentials(account);
    const form = new URLSearchParams({
      client_id: c.client_id,
      client_version: c.client_version,
      client_secret: c.client_secret,
      grant_type: 'client_credentials',
    });
    const res = await this.http.send({
      method: 'POST',
      url: this.endpoints(account).auth,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });
    if (res.status < 200 || res.status >= 300) throw new ProviderError('http', res.status);
    if (!isObject(res.body)) throw new ProviderError('invalid_response');
    const token = asString(res.body.access_token);
    if (!token) throw new ProviderError('invalid_response');

    // expires_at is epoch seconds.
    const expiresAt = typeof res.body.expires_at === 'number' ? res.body.expires_at * 1000 : NaN;
    const expiresAtMs =
      Number.isFinite(expiresAt) && expiresAt > Date.now() ? expiresAt : Date.now() + TOKEN_FALLBACK_MS;
    this.tokens.set(key, { token, expiresAtMs });
    return token;
  }

  private credentials(account: ProviderAccount): PhonePeCredentials {
    const c = account.credentials as Partial<PhonePeCredentials>;
    if (!c.client_id || !c.client_secret || !c.client_version) throw new ProviderError('invalid_response');
    return c as PhonePeCredentials;
  }

  private endpoints(account: ProviderAccount): Endpoints {
    // Test-only override so the e2e suite can point at a mock server. Ignored in production.
    const api = this.config.get<string>('PHONEPE_API_BASE_URL');
    if (api && this.config.get('NODE_ENV') === 'test') {
      const base = api.replace(/\/$/, '');
      return {
        api: base,
        auth: this.config.get<string>('PHONEPE_AUTH_URL') ?? `${base}/v1/oauth/token`,
        relaxed: true,
      };
    }
    return account.testMode ? SANDBOX : PRODUCTION;
  }

  /** The browser is sent to this URL, so it must be an https PhonePe page. */
  private isTrustedRedirect(value: string, endpoints: Endpoints): boolean {
    try {
      const url = new URL(value);
      if (endpoints.relaxed) return url.protocol === 'https:' || url.protocol === 'http:';
      return url.protocol === 'https:' && (url.hostname === 'phonepe.com' || url.hostname.endsWith('.phonepe.com'));
    } catch {
      return false;
    }
  }
}
