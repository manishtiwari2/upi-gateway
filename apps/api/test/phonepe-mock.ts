import { createHash } from 'node:crypto';
import { ProviderError } from '../src/providers/provider-error';
import type { ProviderHttpRequest, ProviderHttpResponse } from '../src/providers/provider-http.client';
import { gatewayCredentials } from './helpers';

/**
 * In-memory PhonePe, shaped after the official Standard Checkout v2 docs. It
 * checks every request it receives (token header, form fields, body shape,
 * paise units) so a wrong request fails the test instead of passing silently.
 */
export const PHONEPE_CREDS = gatewayCredentials('phonepe_pg');

interface MockOrder {
  orderId: string;
  amount: number;
  state: 'PENDING' | 'COMPLETED' | 'FAILED';
  txnId: string;
  timestamp: number | undefined;
  utr: string | undefined;
  currency: string | undefined;
  echoedMerchantOrderId: string | undefined;
  echoedOrderId: string | undefined;
  detailAmount: number | undefined;
}

interface MockRefund {
  refundId: string;
  amount: number;
  state: 'PENDING' | 'COMPLETED' | 'FAILED';
  originalMerchantOrderId: string;
}

export interface CompleteOptions {
  amount?: number;
  detailAmount?: number;
  timestamp?: number | null; // null = leave the timestamp out
  utr?: string;
  txnId?: string;
  currency?: string;
  echoedMerchantOrderId?: string;
  /** PhonePe's own order id in the answer, if it should differ from the one it created. */
  echoedOrderId?: string;
  state?: MockOrder['state'];
}

export class PhonePeMock {
  requests: ProviderHttpRequest[] = [];
  tokenCalls = 0;
  tokenExpiresInSec = 3600;
  tokenDelayMs = 0;
  statusDelayMs = 0;
  /** Fail the next call to this path fragment ("pay", "status", "token", "refund"). */
  failNext: { on: string; mode: 'timeout' | 'network' | 'http500' | 'badjson' } | null = null;
  orders = new Map<string, MockOrder>();
  refunds = new Map<string, MockRefund>();
  private validTokens = new Set<string>();
  private counter = 0;

  /** Orders created through the pay API, for assertions. */
  get payRequests() {
    return this.requests.filter((r) => r.url.endsWith('/checkout/v2/pay'));
  }
  statusRequests() {
    return this.requests.filter((r) => /\/checkout\/v2\/order\/.+\/status/.test(r.url));
  }

  revokeTokens() {
    this.validTokens.clear();
  }

  /** The customer paid (or failed). Fields not given default to a matching, fresh payment. */
  complete(orderNo: string, options: CompleteOptions = {}) {
    const order = this.orders.get(orderNo);
    if (!order) throw new Error(`mock has no order ${orderNo}`);
    order.state = options.state ?? 'COMPLETED';
    order.amount = options.amount ?? order.amount;
    order.detailAmount = options.detailAmount;
    order.timestamp = options.timestamp === null ? undefined : (options.timestamp ?? Date.now());
    order.utr = options.utr ?? '412345678901';
    order.txnId = options.txnId ?? `OM_TXN_${orderNo}`;
    order.currency = options.currency;
    order.echoedMerchantOrderId = options.echoedMerchantOrderId;
    order.echoedOrderId = options.echoedOrderId;
  }

  async handle(req: ProviderHttpRequest): Promise<ProviderHttpResponse> {
    this.requests.push(req);
    const failure = this.failNext && req.url.includes(this.failNext.on) ? this.failNext : null;
    if (failure) {
      this.failNext = null;
      if (failure.mode === 'timeout') throw new ProviderError('timeout');
      if (failure.mode === 'network') throw new ProviderError('network');
      if (failure.mode === 'http500') return { status: 500, body: { code: 'INTERNAL_SERVER_ERROR' } };
      return { status: 200, body: null };
    }

    const url = new URL(req.url);
    if (url.pathname.endsWith('/v1/oauth/token')) return this.token(req);

    if (!this.validTokens.has((req.headers?.Authorization ?? '').replace(/^O-Bearer /, ''))) {
      return { status: 401, body: { code: 'UNAUTHORIZED' } };
    }

    if (req.method === 'POST' && url.pathname.endsWith('/checkout/v2/pay')) return this.pay(req);
    const status = /\/checkout\/v2\/order\/([^/]+)\/status$/.exec(url.pathname);
    if (req.method === 'GET' && status) return this.status(decodeURIComponent(status[1]));
    if (req.method === 'POST' && url.pathname.endsWith('/payments/v2/refund')) return this.refund(req);
    const refundStatus = /\/payments\/v2\/refund\/([^/]+)\/status$/.exec(url.pathname);
    if (req.method === 'GET' && refundStatus) return this.refundStatus(decodeURIComponent(refundStatus[1]));
    return { status: 404, body: { code: 'NOT_FOUND' } };
  }

  /** Marks a refund as finished (or failed) on PhonePe's side. */
  settleRefund(refundId: string, state: MockRefund['state']) {
    const refund = this.refunds.get(refundId);
    if (!refund) throw new Error(`mock has no refund ${refundId}`);
    refund.state = state;
  }

  private async token(req: ProviderHttpRequest): Promise<ProviderHttpResponse> {
    if (this.tokenDelayMs) await new Promise((resolve) => setTimeout(resolve, this.tokenDelayMs));
    this.tokenCalls += 1;
    expectEqual(req.method, 'POST');
    expectEqual(req.headers?.['Content-Type'], 'application/x-www-form-urlencoded');
    const form = new URLSearchParams(req.body);
    const ok =
      form.get('client_id') === PHONEPE_CREDS.client_id &&
      form.get('client_secret') === PHONEPE_CREDS.client_secret &&
      form.get('client_version') === PHONEPE_CREDS.client_version &&
      form.get('grant_type') === 'client_credentials';
    if (!ok) return { status: 401, body: { code: 'AUTHORIZATION_FAILED' } };

    const token = `tok_${this.tokenCalls}`;
    this.validTokens.add(token);
    return {
      status: 200,
      body: {
        access_token: token,
        encrypted_access_token: token,
        expires_in: null,
        issued_at: Math.floor(Date.now() / 1000),
        expires_at: Math.floor(Date.now() / 1000) + this.tokenExpiresInSec, // epoch seconds
        token_type: 'O-Bearer',
      },
    };
  }

  private pay(req: ProviderHttpRequest): ProviderHttpResponse {
    expectEqual(req.headers?.['Content-Type'], 'application/json');
    const body = JSON.parse(req.body ?? '{}') as {
      merchantOrderId: string;
      amount: number;
      expireAfter: number;
      paymentFlow: { type: string; merchantUrls: { redirectUrl: string } };
    };
    expectEqual(typeof body.merchantOrderId, 'string');
    expectEqual(Number.isInteger(body.amount) && body.amount >= 100, true); // paise, minimum 100
    expectEqual(body.expireAfter >= 300 && body.expireAfter <= 3600, true);
    expectEqual(body.paymentFlow.type, 'PG_CHECKOUT');
    expectEqual(typeof body.paymentFlow.merchantUrls.redirectUrl, 'string');

    if (this.orders.has(body.merchantOrderId)) {
      return { status: 400, body: { code: 'BAD_REQUEST', message: 'Please check the inputs you have provided.' } };
    }
    this.counter += 1;
    const orderId = `OMO${this.counter}`;
    this.orders.set(body.merchantOrderId, {
      orderId,
      amount: body.amount,
      state: 'PENDING',
      txnId: '',
      timestamp: undefined,
      utr: undefined,
      currency: undefined,
      echoedMerchantOrderId: undefined,
      echoedOrderId: undefined,
      detailAmount: undefined,
    });
    return {
      status: 200,
      body: {
        orderId,
        state: 'PENDING',
        expireAt: Date.now() + body.expireAfter * 1000,
        redirectUrl: `https://mercury-uat.phonepe.com/transact/uat_v2?token=${createHash('sha256').update(orderId).digest('hex').slice(0, 16)}`,
      },
    };
  }

  private async status(merchantOrderId: string): Promise<ProviderHttpResponse> {
    if (this.statusDelayMs) await new Promise((resolve) => setTimeout(resolve, this.statusDelayMs));
    const order = this.orders.get(merchantOrderId);
    if (!order) {
      return {
        status: 404,
        body: { code: 'INVALID_MERCHANT_ORDER_ID', message: 'No entry found for given merchant order id' },
      };
    }
    const attempt =
      order.state === 'PENDING'
        ? []
        : [
            {
              paymentMode: 'UPI_INTENT',
              transactionId: order.txnId,
              ...(order.timestamp === undefined ? {} : { timestamp: order.timestamp }), // epoch ms
              amount: order.detailAmount ?? order.amount,
              state: order.state,
              ...(order.state === 'COMPLETED'
                ? { rail: { type: 'UPI', utr: order.utr } }
                : { errorCode: 'INVALID_MPIN' }),
            },
          ];
    return {
      status: 200,
      body: {
        orderId: order.echoedOrderId ?? order.orderId,
        state: order.state,
        amount: order.amount,
        expireAt: Date.now() + 600_000,
        paymentDetails: attempt,
        ...(order.currency ? { currency: order.currency } : {}),
        ...(order.echoedMerchantOrderId ? { merchantOrderId: order.echoedMerchantOrderId } : {}),
      },
    };
  }

  private refund(req: ProviderHttpRequest): ProviderHttpResponse {
    const body = JSON.parse(req.body ?? '{}') as {
      merchantRefundId: string;
      originalMerchantOrderId: string;
      amount: number;
    };
    expectEqual(typeof body.merchantRefundId, 'string');
    expectEqual(Number.isInteger(body.amount), true);
    const order = this.orders.get(body.originalMerchantOrderId);
    if (!order || order.state !== 'COMPLETED' || body.amount < 100 || body.amount > order.amount) {
      return { status: 400, body: { code: 'BAD_REQUEST' } };
    }
    this.counter += 1;
    const refundId = `OMR${this.counter}`;
    this.refunds.set(body.merchantRefundId, {
      refundId,
      amount: body.amount,
      state: 'PENDING',
      originalMerchantOrderId: body.originalMerchantOrderId,
    });
    return { status: 200, body: { refundId, amount: body.amount, state: 'PENDING' } };
  }

  private refundStatus(merchantRefundId: string): ProviderHttpResponse {
    const refund = this.refunds.get(merchantRefundId);
    if (!refund) return { status: 404, body: { code: 'NOT_FOUND' } };
    return {
      status: 200,
      body: {
        originalMerchantOrderId: refund.originalMerchantOrderId,
        amount: refund.amount,
        state: refund.state,
        timestamp: Date.now(),
        refundId: refund.refundId,
      },
    };
  }
}

function expectEqual(actual: unknown, expected: unknown): void {
  if (actual !== expected) throw new Error(`PhonePe mock: expected ${String(expected)} but got ${String(actual)}`);
}

/** The Authorization header PhonePe sends with a SHA-mode webhook (SHA-256 hex of "username:password"). */
export function phonepeWebhookAuth(
  username = PHONEPE_CREDS.webhook_username,
  password = PHONEPE_CREDS.webhook_password,
) {
  return createHash('sha256').update(`${username}:${password}`).digest('hex');
}

/** A webhook body in the shape documented for checkout.order.completed / checkout.order.failed. */
export function phonepeWebhookBody(
  merchantOrderId: string,
  state: 'COMPLETED' | 'FAILED' = 'COMPLETED',
  amount = 49900,
) {
  return {
    event: state === 'COMPLETED' ? 'checkout.order.completed' : 'checkout.order.failed',
    payload: {
      orderId: 'OMO1',
      merchantId: 'merchantId',
      merchantOrderId,
      state,
      amount,
      expireAt: Date.now() + 600_000,
      paymentDetails: [{ paymentMode: 'UPI_QR', transactionId: 'OM12334', timestamp: Date.now(), amount, state }],
    },
  };
}
