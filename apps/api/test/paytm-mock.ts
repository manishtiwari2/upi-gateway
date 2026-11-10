import { paytmChecksum, paytmParamsString, verifyPaytmChecksum } from '../src/providers/paytm/paytm-checksum';
import { ProviderError } from '../src/providers/provider-error';
import type { ProviderHttpRequest, ProviderHttpResponse } from '../src/providers/provider-http.client';
import { gatewayCredentials } from './helpers';

/**
 * In-memory Paytm, shaped after the official docs. Every request must carry a
 * valid signature (head.signature over the exact JSON of body) and documented
 * fields, so a wrong request fails the test instead of passing silently.
 */
export const PAYTM_CREDS = gatewayCredentials('paytm_pg');

/** Paytm prints txnDate as "YYYY-MM-DD HH:mm:ss" in IST. */
export function istString(date: Date): string {
  return new Date(date.getTime() + 330 * 60_000).toISOString().slice(0, 19).replace('T', ' ');
}

interface MockOrder {
  amountRupees: string;
  status: 'PENDING' | 'TXN_SUCCESS' | 'TXN_FAILURE';
  txnId: string;
  txnDate: string | undefined;
  echoedOrderId: string | undefined;
  echoedMid: string | undefined;
}

interface MockRefund {
  refundId: string;
  status: 'PENDING' | 'TXN_SUCCESS' | 'TXN_FAILURE';
  code: string;
}

export interface PaytmCompleteOptions {
  amountRupees?: string;
  status?: MockOrder['status'];
  txnDate?: string | null; // null = leave it out
  txnId?: string;
  echoedOrderId?: string;
  echoedMid?: string;
}

export class PaytmMock {
  requests: ProviderHttpRequest[] = [];
  orders = new Map<string, MockOrder>();
  refunds = new Map<string, MockRefund>();
  statusDelayMs = 0;
  failNext: { on: string; mode: 'timeout' | 'network' | 'http500' | 'badjson' } | null = null;
  private counter = 0;

  statusRequests() {
    return this.requests.filter((r) => r.url.endsWith('/v3/order/status'));
  }
  initiateRequests() {
    return this.requests.filter((r) => r.url.includes('/initiateTransaction'));
  }

  /** The customer paid (or failed). Fields not given default to a matching, fresh payment. */
  complete(orderNo: string, options: PaytmCompleteOptions = {}) {
    const order = this.orders.get(orderNo);
    if (!order) throw new Error(`mock has no order ${orderNo}`);
    order.status = options.status ?? 'TXN_SUCCESS';
    order.amountRupees = options.amountRupees ?? order.amountRupees;
    order.txnDate = options.txnDate === null ? undefined : (options.txnDate ?? istString(new Date()));
    order.txnId = options.txnId ?? `PAYTM_TXN_${orderNo}`;
    order.echoedOrderId = options.echoedOrderId;
    order.echoedMid = options.echoedMid;
  }

  settleRefund(refId: string, status: MockRefund['status'], code = '10') {
    const refund = this.refunds.get(refId);
    if (!refund) throw new Error(`mock has no refund ${refId}`);
    refund.status = status;
    refund.code = code;
  }

  async handle(req: ProviderHttpRequest): Promise<ProviderHttpResponse> {
    this.requests.push(req);
    const failure = this.failNext && req.url.includes(this.failNext.on) ? this.failNext : null;
    if (failure) {
      this.failNext = null;
      if (failure.mode === 'timeout') throw new ProviderError('timeout');
      if (failure.mode === 'network') throw new ProviderError('network');
      if (failure.mode === 'http500') return { status: 500, body: { body: { resultInfo: { resultStatus: 'U' } } } };
      return { status: 200, body: null };
    }

    const url = new URL(req.url);
    const sent = JSON.parse(req.body ?? '{}') as { body: Record<string, unknown>; head: { signature?: string } };
    expectTrue(req.method === 'POST', 'POST');
    expectTrue(req.headers?.['Content-Type'] === 'application/json', 'JSON content type');
    expectTrue(typeof sent.head?.signature === 'string', 'head.signature');
    // The signature covers the exact JSON text of body.
    if (!verifyPaytmChecksum(JSON.stringify(sent.body), PAYTM_CREDS.merchant_key, sent.head.signature as string)) {
      return reply({ resultStatus: 'F', resultCode: '2005', resultMsg: 'Checksum provided is invalid' });
    }
    expectTrue(sent.body.mid === PAYTM_CREDS.merchant_id, 'mid');

    if (url.pathname.endsWith('/theia/api/v1/initiateTransaction')) return this.initiate(url, sent.body);
    if (url.pathname.endsWith('/v3/order/status')) return this.status(sent.body);
    if (url.pathname.endsWith('/refund/apply')) return this.refund(sent.body);
    if (url.pathname.endsWith('/v2/refund/status')) return this.refundStatus(sent.body);
    return { status: 404, body: null };
  }

  private initiate(url: URL, body: Record<string, unknown>): ProviderHttpResponse {
    expectTrue(url.searchParams.get('mid') === PAYTM_CREDS.merchant_id, 'query mid');
    expectTrue(url.searchParams.get('orderId') === body.orderId, 'query orderId');
    expectTrue(body.requestType === 'Payment', 'requestType');
    expectTrue(body.websiteName === PAYTM_CREDS.website, 'websiteName');
    expectTrue(
      typeof body.callbackUrl === 'string' && body.callbackUrl.includes('/v1/callbacks/paytm_pg/'),
      'callbackUrl',
    );
    const amount = body.txnAmount as { value: string; currency: string };
    expectTrue(/^\d+\.\d{2}$/.test(amount.value) && amount.currency === 'INR', 'txnAmount rupees string');
    expectTrue(typeof (body.userInfo as { custId?: string })?.custId === 'string', 'userInfo.custId');
    expectTrue(String(body.orderId).length <= 50, 'orderId length');

    this.counter += 1;
    this.orders.set(String(body.orderId), {
      amountRupees: amount.value,
      status: 'PENDING',
      txnId: '',
      txnDate: undefined,
      echoedOrderId: undefined,
      echoedMid: undefined,
    });
    return reply({ resultStatus: 'S', resultCode: '0000', resultMsg: 'Success' }, { txnToken: `tt_${this.counter}` });
  }

  private async status(body: Record<string, unknown>): Promise<ProviderHttpResponse> {
    if (this.statusDelayMs) await new Promise((resolve) => setTimeout(resolve, this.statusDelayMs));
    const order = this.orders.get(String(body.orderId));
    if (!order) return reply({ resultStatus: 'NO_RECORD_FOUND', resultCode: '294', resultMsg: 'No Record Found' });
    return reply(
      { resultStatus: order.status, resultCode: order.status === 'TXN_SUCCESS' ? '01' : '400', resultMsg: 'x' },
      {
        txnId: order.txnId,
        orderId: order.echoedOrderId ?? body.orderId,
        mid: order.echoedMid ?? PAYTM_CREDS.merchant_id,
        txnAmount: order.amountRupees,
        ...(order.txnDate ? { txnDate: order.txnDate } : {}),
        paymentMode: 'UPI',
      },
    );
  }

  /** Makes the next /refund/apply and /v2/refund/status answer with exactly this result (to test Paytm's codes). */
  forceRefundResult: { status: string; code: string } | null = null;

  private refund(body: Record<string, unknown>): ProviderHttpResponse {
    if (this.forceRefundResult)
      return reply({
        resultStatus: this.forceRefundResult.status,
        resultCode: this.forceRefundResult.code,
        resultMsg: 'x',
      });
    expectTrue(body.txnType === 'REFUND', 'txnType');
    expectTrue(typeof body.txnId === 'string' && body.txnId.length > 0, 'txnId');
    expectTrue(typeof body.refId === 'string' && String(body.refId).length <= 50, 'refId');
    expectTrue(/^\d+\.\d{2}$/.test(String(body.refundAmount)), 'refundAmount rupees string');
    const order = this.orders.get(String(body.orderId));
    if (!order || order.status !== 'TXN_SUCCESS' || Number(body.refundAmount) > Number(order.amountRupees)) {
      return reply({ resultStatus: 'TXN_FAILURE', resultCode: '619', resultMsg: 'Invalid refund amount' });
    }
    this.counter += 1;
    const refundId = `PRF${this.counter}`;
    this.refunds.set(String(body.refId), { refundId, status: 'PENDING', code: '601' });
    return reply({ resultStatus: 'PENDING', resultCode: '601', resultMsg: 'Refund request was raised' }, { refundId });
  }

  private refundStatus(body: Record<string, unknown>): ProviderHttpResponse {
    if (this.forceRefundResult)
      return reply({
        resultStatus: this.forceRefundResult.status,
        resultCode: this.forceRefundResult.code,
        resultMsg: 'x',
      });
    const refund = this.refunds.get(String(body.refId));
    if (!refund) return reply({ resultStatus: 'TXN_FAILURE', resultCode: '631', resultMsg: 'Record not found' });
    return reply(
      { resultStatus: refund.status, resultCode: refund.code, resultMsg: 'x' },
      { refundId: refund.refundId },
    );
  }
}

function reply(resultInfo: Record<string, string>, extra: Record<string, unknown> = {}): ProviderHttpResponse {
  return { status: 200, body: { head: { signature: 'mock' }, body: { resultInfo, ...extra } } };
}

function expectTrue(condition: boolean, what: string): void {
  if (!condition) throw new Error(`Paytm mock: request is missing or has a wrong ${what}`);
}

/** The form fields Paytm's browser callback posts, signed like Paytm does (CHECKSUMHASH). */
export function paytmCallbackForm(
  orderNo: string,
  overrides: Record<string, string> = {},
  key = PAYTM_CREDS.merchant_key,
): Record<string, string> {
  const params: Record<string, string> = {
    MID: PAYTM_CREDS.merchant_id,
    ORDERID: orderNo,
    TXNID: `PAYTM_TXN_${orderNo}`,
    BANKTXNID: 'null',
    TXNAMOUNT: '499.00',
    CURRENCY: 'INR',
    STATUS: 'TXN_SUCCESS',
    RESPCODE: '01',
    RESPMSG: 'Txn Success',
    TXNDATE: istString(new Date()),
    ...overrides,
  };
  return { ...params, CHECKSUMHASH: paytmChecksum(paytmParamsString(params), key) };
}
