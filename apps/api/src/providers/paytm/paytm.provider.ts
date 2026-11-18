/**
 * Paytm Payment Gateway: Initiate Transaction (JSON) + Show Payment Page (browser form POST).
 *
 * Official docs (read on 2026-11-10; re-check before changing anything here):
 *  - Initiate Transaction API: https://business.paytm.com/docs/api/initiate-transaction-api
 *  - Show Payment Page:        https://business.paytm.com/docs/show-payment-page
 *  - Transaction Status v3:    https://business.paytm.com/docs/api/v3/transaction-status-api
 *  - Refund / Refund Status:   https://business.paytm.com/docs/api/refund-api , https://business.paytm.com/docs/api/refund-status-api
 *  - Callback and webhook:     https://business.paytm.com/docs/callback-and-webhook
 *  - Checksum:                 https://business.paytm.com/docs/checksum-implementation (see paytm-checksum.ts)
 *
 * Facts taken from those pages:
 *  - Every API call is signed: head.signature = checksum of JSON.stringify(body) with the merchant key.
 *  - Amounts are rupee STRINGS with two decimals ("249.50"), converted here with rupeesToPaise/paiseToRupees.
 *  - Initiate returns body.txnToken (valid 15 minutes) when resultInfo.resultStatus is "S". The customer is then
 *    sent to showPaymentPage with a form POST of mid, orderId and txnToken.
 *  - Status v3: resultInfo.resultStatus is TXN_SUCCESS | TXN_FAILURE | PENDING | NO_RECORD_FOUND; the answer has
 *    txnId, orderId, txnAmount ("1.00") and txnDate ("YYYY-MM-DD HH:mm:ss", no timezone in the docs: the account
 *    owner confirmed it is IST, +05:30). There is no currency field; Paytm is INR only.
 *  - The callback is the customer's BROWSER posting a form (ORDERID, STATUS, ... CHECKSUMHASH) to our callbackUrl.
 *    We verify the checksum, never trust the claimed status, confirm with the status API and send the browser back
 *    to the pay page. Paytm's server-to-server "Payment Status webhook" format is not implemented (not in the
 *    pages above); status polling covers it.
 *  - Responses are not signature-checked here: they come straight from Paytm over TLS to a request we made, and
 *    re-serialising parsed JSON cannot reproduce the exact signed text. Browser-supplied data (callbacks) is
 *    always checksum-verified.
 *  - `bankTxnId` is not documented as a UTR, so no UTR is stored for Paytm payments.
 */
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
import { paytmChecksum, paytmParamsString, verifyPaytmChecksum } from './paytm-checksum';

interface Hosts {
  /** Initiate Transaction and Show Payment Page. */
  checkout: string;
  /** Status and refund APIs. */
  gateway: string;
}

const STAGING: Hosts = {
  checkout: 'https://securestage.paytmpayments.com',
  gateway: 'https://securegw-stage.paytmpayments.in',
};
const PRODUCTION: Hosts = {
  checkout: 'https://secure.paytmpayments.com',
  gateway: 'https://securegw.paytmpayments.in',
};

// Refund result codes (https://business.paytm.com/docs/api/refund-api and .../refund-status-api, read 2026-11-10).
/** /v2/refund/status: "Record not found". Paytm has no such refund (yet). */
const REFUND_NOT_FOUND_CODE = '631';
/** Checksum invalid, MID invalid, PaytmId invalid: our request was not processed at all. */
const PAYTM_CREDENTIAL_CODES = new Set(['330', '335', '328']);
/** /refund/apply: Paytm refused this request, nothing was refunded. */
const APPLY_REFUSED_CODES = new Set([
  '600',
  '607',
  '619',
  '627',
  '635',
  '640',
  '651',
  '654',
  '655',
  '656',
  '657',
  '658',
  '659',
  '660',
  '661',
  '670',
]);
/** /v2/refund/status: this refund failed (invalid request, balance, or the bank could not process it). */
const STATUS_FAILED_CODES = new Set(['600', '602', '620', '663', '664', '665', '666', '667', '668', '669']);

/** txnToken is valid 15 minutes; stop reusing it a minute early. */
const TOKEN_VALID_MS = 14 * 60_000;
const IST_OFFSET = '+05:30';

interface PaytmCredentials {
  merchant_id: string;
  merchant_key: string;
  /** WEBSTAGING for the staging environment, DEFAULT for production. */
  website: string;
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const asString = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);

/** "YYYY-MM-DD HH:mm:ss" in IST to a Date, or null. A fraction (".0") is allowed and dropped. */
export function parsePaytmDate(value: unknown): Date | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.\d{1,3})?$/.exec(value.trim());
  if (!match) return null;
  const date = new Date(`${match[1]}T${match[2]}${IST_OFFSET}`);
  return Number.isNaN(date.getTime()) ? null : date;
}

@Injectable()
export class PaytmProvider implements PaymentProvider, OnModuleInit {
  readonly provider = 'PAYTM_PG' as const;
  /** The txnToken lasts 15 minutes and re-initiating the same orderId is not documented as safe. */
  readonly allowsNewSession = false;
  private readonly logger = new Logger(PaytmProvider.name);

  constructor(
    private readonly http: ProviderHttpClient,
    private readonly registry: ProviderRegistry,
    private readonly config: ConfigService,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  // ── Initiate transaction + show payment page ───────────────────────────────
  async createCheckout(order: ProviderOrder, account: ProviderAccount): Promise<CheckoutSession> {
    const c = this.credentials(account);
    const hosts = this.hosts(account);
    const body = {
      requestType: 'Payment',
      mid: c.merchant_id,
      websiteName: c.website,
      orderId: order.orderNo,
      callbackUrl: account.callbackUrl,
      txnAmount: { value: paiseToRupees(order.amountPaise), currency: 'INR' },
      userInfo: { custId: `CUST_${order.orderNo}` }, // an opaque id: no customer data is sent
    };

    // One attempt only: a retry could create a second payment session.
    const res = await this.post(
      `${hosts.checkout}/theia/api/v1/initiateTransaction?mid=${encodeURIComponent(c.merchant_id)}&orderId=${encodeURIComponent(order.orderNo)}`,
      body,
      c.merchant_key,
    );
    if (res.status < 200 || res.status >= 300 || !isObject(res.body) || !isObject(res.body.body)) {
      throw new ProviderError(res.status >= 200 && res.status < 300 ? 'invalid_response' : 'http', res.status);
    }
    const result = res.body.body;
    const info = isObject(result.resultInfo) ? result.resultInfo : {};
    const txnToken = asString(result.txnToken);
    if (info.resultStatus !== 'S' || !txnToken) throw new ProviderError('invalid_response');

    return {
      browser: {
        type: 'form',
        action: `${hosts.checkout}/theia/api/v1/showPaymentPage?mid=${encodeURIComponent(c.merchant_id)}&orderId=${encodeURIComponent(order.orderNo)}`,
        method: 'POST',
        fields: { mid: c.merchant_id, orderId: order.orderNo, txnToken },
      },
      internal: {},
      validUntil: new Date(Date.now() + TOKEN_VALID_MS),
    };
  }

  // ── Transaction status ─────────────────────────────────────────────────────
  async checkStatus(order: ProviderOrder, account: ProviderAccount): Promise<ProviderEvidence> {
    try {
      const c = this.credentials(account);
      const res = await this.post(
        `${this.hosts(account).gateway}/v3/order/status`,
        { mid: c.merchant_id, orderId: order.orderNo },
        c.merchant_key,
      );
      if (res.status < 200 || res.status >= 300 || !isObject(res.body) || !isObject(res.body.body)) {
        return this.pending(order, { httpStatus: res.status });
      }
      return this.evidenceFromStatus(order, c, res.body.body);
    } catch (error) {
      this.logger.warn(`Status check failed for ${order.orderNo}: ${describeError(error)}`);
      return this.pending(order, { error: error instanceof ProviderError ? error.kind : 'error' });
    }
  }

  private evidenceFromStatus(order: ProviderOrder, c: PaytmCredentials, body: Json): ProviderEvidence {
    const info = isObject(body.resultInfo) ? body.resultInfo : {};
    const status = asString(info.resultStatus);
    if (status === 'TXN_FAILURE') return { ...this.pending(order, body), status: 'failed' };
    if (status !== 'TXN_SUCCESS') return this.pending(order, body);

    // The answer must be about our order and our merchant account.
    const orderId = asString(body.orderId);
    if (orderId && orderId !== order.orderNo) return this.pending(order, { mismatch: 'orderId' });
    const mid = asString(body.mid);
    if (mid && mid !== c.merchant_id) return this.pending(order, { mismatch: 'mid' });

    const amount = asString(body.txnAmount);
    if (!amount || !/^\d+(\.\d{1,2})?$/.test(amount)) return this.pending(order, { mismatch: 'amount' });
    const txnId = asString(body.txnId);
    if (!txnId) return this.pending(order, { mismatch: 'txnId' });

    return {
      status: 'paid',
      orderNo: order.orderNo,
      amountPaise: rupeesToPaise(amount),
      currency: 'INR', // Paytm is INR only and the answer has no currency field
      providerTxnId: txnId,
      occurredAt: parsePaytmDate(body.txnDate),
      raw: body,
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

  // ── Callback (the customer's browser posts a form) ─────────────────────────
  verifyCallback(
    rawBody: Buffer,
    _headers: Record<string, string | undefined>,
    account: ProviderAccount,
  ): CallbackResult {
    const rejected: CallbackResult = { authentic: false, orderNo: null };
    const c = account.credentials as Partial<PaytmCredentials>;
    if (!c.merchant_key || !c.merchant_id) return rejected;

    const params: Record<string, string> = {};
    for (const [name, value] of new URLSearchParams(rawBody.toString('utf8'))) {
      if (!(name in params)) params[name] = value;
    }
    const checksum = params.CHECKSUMHASH;
    if (!checksum) return rejected;
    delete params.CHECKSUMHASH;

    if (!verifyPaytmChecksum(paytmParamsString(params), c.merchant_key, checksum)) return rejected;
    // Signed for another merchant (same checksum scheme, different account): not ours.
    if (params.MID !== c.merchant_id) return rejected;

    return { authentic: true, orderNo: params.ORDERID ?? null, browserRedirect: true };
  }

  // ── Refunds ────────────────────────────────────────────────────────────────
  async refund(
    order: ProviderOrder,
    refund: ProviderRefundRequest,
    account: ProviderAccount,
  ): Promise<ProviderRefundResult> {
    const c = this.credentials(account);
    if (!order.providerTxnId) throw new ProviderError('invalid_response'); // Paytm needs its own TXNID
    const res = await this.post(
      `${this.hosts(account).gateway}/refund/apply`,
      {
        mid: c.merchant_id,
        txnType: 'REFUND',
        orderId: order.orderNo,
        txnId: order.providerTxnId,
        refId: this.refId(refund),
        refundAmount: paiseToRupees(refund.amountPaise),
      },
      c.merchant_key,
    );
    return this.refundResult(res, 'apply');
  }

  async checkRefund(
    order: ProviderOrder,
    refund: ProviderRefundRequest,
    account: ProviderAccount,
  ): Promise<ProviderRefundResult> {
    const c = this.credentials(account);
    const res = await this.post(
      `${this.hosts(account).gateway}/v2/refund/status`,
      { mid: c.merchant_id, orderId: order.orderNo, refId: this.refId(refund) },
      c.merchant_key,
    );
    return this.refundResult(res, 'status');
  }

  /** Paytm's refId: at most 50 characters; our refund id without hyphens. */
  private refId(refund: ProviderRefundRequest): string {
    return refund.id.replace(/-/g, '');
  }

  /**
   * Paytm reports MANY things as TXN_FAILURE, and most of them are not "this refund failed": on /refund/apply the
   * answers 617 (already raised), 626 (another refund in progress), 628 (pending at the bank), 629 (already
   * successful) and 652 (system issue) mean the refund exists or may exist. Mapping them to `failed` would free the
   * amount for a second refund. So `failed` is limited to the codes the docs describe as a refusal, and every other
   * code is left `pending` for the status API to settle. Wrong credentials are an error, not a refund result.
   */
  private refundResult(res: ProviderHttpResponse, call: 'apply' | 'status'): ProviderRefundResult {
    if (res.status < 200 || res.status >= 300 || !isObject(res.body) || !isObject(res.body.body)) {
      throw new ProviderError(res.status >= 200 && res.status < 300 ? 'invalid_response' : 'http', res.status);
    }
    const body = res.body.body;
    const info = isObject(body.resultInfo) ? body.resultInfo : {};
    const status = asString(info.resultStatus);
    const code = asString(info.resultCode);
    const raw = { resultStatus: status, resultCode: code };
    const providerRefundId = asString(body.refundId) ?? null;

    if (status === 'TXN_SUCCESS') return { status: 'processed', providerRefundId, raw };
    if (status === 'TXN_FAILURE' || status === 'NO_RECORD_FOUND') {
      if (call === 'status' && (code === REFUND_NOT_FOUND_CODE || status === 'NO_RECORD_FOUND')) {
        return { status: 'pending', notFound: true, providerRefundId: null, raw };
      }
      if (code !== undefined && PAYTM_CREDENTIAL_CODES.has(code)) throw new ProviderError('invalid_response');
      const refused = call === 'apply' ? APPLY_REFUSED_CODES : STATUS_FAILED_CODES;
      if (code !== undefined && refused.has(code)) return { status: 'failed', providerRefundId, raw };
    }
    return { status: 'pending', providerRefundId, raw };
  }

  // ── HTTP, signing and hosts ────────────────────────────────────────────────
  /** POST {head:{signature}, body}. The signature covers the exact JSON text of `body`. */
  private post(url: string, body: Json, merchantKey: string): Promise<ProviderHttpResponse> {
    const signature = paytmChecksum(JSON.stringify(body), merchantKey);
    return this.http.send({
      method: 'POST',
      url,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ body, head: { signature } }),
    });
  }

  private credentials(account: ProviderAccount): PaytmCredentials {
    const c = account.credentials as Partial<PaytmCredentials>;
    if (!c.merchant_id || !c.merchant_key || !c.website) throw new ProviderError('invalid_response');
    return c as PaytmCredentials;
  }

  private hosts(account: ProviderAccount): Hosts {
    // Test-only override so tests can point at a mock server. Ignored unless NODE_ENV is exactly "test".
    const base = this.config.get<string>('PAYTM_API_BASE_URL');
    if (base && this.config.get('NODE_ENV') === 'test') {
      const trimmed = base.replace(/\/$/, '');
      return { checkout: trimmed, gateway: trimmed };
    }
    return account.testMode ? STAGING : PRODUCTION;
  }
}
