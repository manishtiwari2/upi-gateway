import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PaymentEvidenceService } from '../src/providers/payment-evidence.service';
import { ProviderGatewayService } from '../src/providers/provider-gateway.service';
import { ProviderHttpClient } from '../src/providers/provider-http.client';
import { paytmChecksum } from '../src/providers/paytm/paytm-checksum';
import { parsePaytmDate } from '../src/providers/paytm/paytm.provider';
import type { PrismaService } from '../src/prisma/prisma.service';
import { PAYTM_CREDS, PaytmMock, istString, paytmCallbackForm } from './paytm-mock';
import {
  LEAK_MARKER,
  approve,
  asKey,
  captureOutput,
  createApp,
  createGatewayAccount,
  createKey,
  resetDatabase,
  signup,
} from './helpers';

describe('Paytm PG', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let evidence: PaymentEvidenceService;
  const mock = new PaytmMock();

  beforeAll(async () => {
    ({ app, prisma } = await createApp());
    evidence = app.get(PaymentEvidenceService);
    jest.spyOn(app.get(ProviderHttpClient), 'send').mockImplementation((req) => mock.handle(req));
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase(prisma);
    mock.requests = [];
    mock.orders.clear();
    mock.refunds.clear();
    mock.statusDelayMs = 0;
    mock.failNext = null;
  });

  const server = () => app.getHttpServer();
  const view = (orderNo: string) => request(server()).get(`/v1/checkout/${orderNo}`);
  const start = (orderNo: string) => request(server()).post(`/v1/checkout/${orderNo}/start`);
  const orderOf = (orderNo: string) => prisma.order.findUniqueOrThrow({ where: { orderNo } });
  const allowRecheck = (orderNo: string) =>
    prisma.order.update({ where: { orderNo }, data: { lastCheckedAt: new Date(Date.now() - 60_000) } });

  async function merchant(testMode = true) {
    const owner = await signup(app);
    await approve(prisma, owner.merchantId);
    const key = await createKey(app, owner.token, 'live');
    const account = await createGatewayAccount(app, owner.token, 'paytm_pg', { test_mode: testMode });
    return { owner, key, account, token: account.callback_url.split('/').pop() as string };
  }

  async function newOrder(m: Awaited<ReturnType<typeof merchant>>, amount = '499') {
    const res = await asKey(request(server()).post('/v1/orders'), m.key)
      .send({ amount, client_order_id: `c-${Math.random().toString(36).slice(2)}` })
      .expect(201);
    return res.body.order_no as string;
  }

  async function startedOrder(testMode = true) {
    const m = await merchant(testMode);
    const orderNo = await newOrder(m);
    await start(orderNo).expect(200);
    return { ...m, orderNo };
  }

  /** Posts the form the customer's browser sends back from Paytm. */
  const callback = (token: string, fields: Record<string, string>, provider = 'paytm_pg') =>
    request(server()).post(`/v1/callbacks/${provider}/${token}`).type('form').send(fields);
  const returnUrl = (orderNo: string) => `https://pay.test/pay/${orderNo}?returned=1`;

  describe('initiate transaction + show payment page', () => {
    it('sends the documented signed request to staging and returns the payment page form', async () => {
      const m = await merchant(true);
      const orderNo = await newOrder(m);
      const res = await start(orderNo).expect(200);

      const sent = mock.initiateRequests()[0];
      expect(sent.url).toBe(
        `https://securestage.paytmpayments.com/theia/api/v1/initiateTransaction?mid=${PAYTM_CREDS.merchant_id}&orderId=${orderNo}`,
      );
      const body = (JSON.parse(sent.body!) as { body: Record<string, unknown> }).body;
      expect(body).toMatchObject({
        requestType: 'Payment',
        mid: PAYTM_CREDS.merchant_id,
        websiteName: 'WEBSTAGING',
        orderId: orderNo,
        txnAmount: { value: '499.00', currency: 'INR' },
        callbackUrl: m.account.callback_url,
      });
      expect(JSON.stringify(body)).not.toContain('@'); // no customer data is sent

      expect(res.body.checkout).toEqual({
        type: 'form',
        action: `https://securestage.paytmpayments.com/theia/api/v1/showPaymentPage?mid=${PAYTM_CREDS.merchant_id}&orderId=${orderNo}`,
        method: 'POST',
        fields: { mid: PAYTM_CREDS.merchant_id, orderId: orderNo, txnToken: expect.stringMatching(/^tt_/) },
      });
      expect(JSON.stringify(res.body)).not.toContain(PAYTM_CREDS.merchant_key);
    });

    it('uses the production hosts when test mode is off', async () => {
      const m = await merchant(false);
      const res = await start(await newOrder(m)).expect(200);
      expect(mock.initiateRequests()[0].url).toMatch(
        /^https:\/\/secure\.paytmpayments\.com\/theia\/api\/v1\/initiateTransaction\?/,
      );
      expect(res.body.checkout.action).toMatch(
        /^https:\/\/secure\.paytmpayments\.com\/theia\/api\/v1\/showPaymentPage\?/,
      );
    });

    it('uses the exact amount with two decimals', async () => {
      const m = await merchant();
      await start(await newOrder(m, '1234.5')).expect(200);
      const body = (JSON.parse(mock.initiateRequests()[0].body!) as { body: { txnAmount: { value: string } } }).body;
      expect(body.txnAmount.value).toBe('1234.50');
    });

    it('creates one Paytm order when many customers open the page together', async () => {
      const m = await merchant();
      const orderNo = await newOrder(m);
      const responses = await Promise.all(Array.from({ length: 6 }, () => start(orderNo)));
      expect(responses.every((r) => r.status === 200)).toBe(true);
      expect(mock.initiateRequests()).toHaveLength(1);
    });

    it.each(['timeout', 'network', 'http500', 'badjson'] as const)(
      'answers 502 and leaves the order usable when Paytm fails (%s)',
      async (mode) => {
        const m = await merchant();
        const orderNo = await newOrder(m);
        mock.failNext = { on: 'initiateTransaction', mode };
        const output = captureOutput();
        let res;
        try {
          res = await start(orderNo).expect(502);
        } finally {
          output.restore();
        }
        expect(JSON.stringify(res.body)).not.toContain(LEAK_MARKER);
        expect(output.text()).not.toContain(LEAK_MARKER);
        await start(orderNo).expect(200);
      },
    );

    it('answers 502 when Paytm refuses the signature', async () => {
      // The merchant saved a different 16-character key than the one Paytm holds.
      const m = await merchant();
      await request(server())
        .patch(`/v1/merchant/payment-accounts/${m.account.id}`)
        .set('Authorization', `Bearer ${m.owner.token}`)
        .send({ credentials: { ...PAYTM_CREDS, merchant_key: 'a-different-key!' } })
        .expect(200);
      await start(await newOrder(m)).expect(502);
    });

    it('does not replace a lapsed session (the same orderId cannot safely be initiated twice)', async () => {
      const a = await startedOrder();
      const saved = (await orderOf(a.orderNo)).providerCheckout as Record<string, unknown>;
      await prisma.order.update({
        where: { orderNo: a.orderNo },
        data: { providerCheckout: { ...saved, validUntil: new Date(Date.now() - 1000).toISOString() } },
      });
      await start(a.orderNo).expect(409);
      expect(mock.initiateRequests()).toHaveLength(1);
    });
  });

  describe('transaction status', () => {
    it('marks the order paid from the status API, reading txnDate as IST', async () => {
      const a = await startedOrder();
      const paidAt = new Date(Date.now() - 30_000);
      mock.complete(a.orderNo, { txnDate: istString(paidAt) });

      expect((await view(a.orderNo).expect(200)).body.status).toBe('paid');
      const order = await orderOf(a.orderNo);
      expect(order).toMatchObject({
        status: 'PAID',
        verifiedBy: 'PROVIDER',
        providerTxnId: `PAYTM_TXN_${a.orderNo}`,
        utr: null, // bankTxnId is not documented as a UTR
      });
      expect(Math.abs(order.paidAt!.getTime() - paidAt.getTime())).toBeLessThan(1000);

      const sent = mock.statusRequests()[0];
      expect(sent.url).toBe('https://securegw-stage.paytmpayments.in/v3/order/status');
      expect(JSON.parse(sent.body!).body).toEqual({ mid: PAYTM_CREDS.merchant_id, orderId: a.orderNo });
      expect(JSON.stringify(order.providerResponse)).not.toContain(PAYTM_CREDS.merchant_key); // the MID is public, the key is not
    });

    it('rejects a txnDate that would only be "now" if it were UTC (5.5 hours off)', async () => {
      const a = await startedOrder();
      mock.complete(a.orderNo, { txnDate: new Date().toISOString().slice(0, 19).replace('T', ' ') });
      expect((await view(a.orderNo).expect(200)).body.status).toBe('pending');
    });

    const rejected: [string, Parameters<PaytmMock['complete']>[1]][] = [
      ['amount one paisa higher', { amountRupees: '499.01' }],
      ['amount one paisa lower', { amountRupees: '498.99' }],
      ['no txnDate', { txnDate: null }],
      ['an unreadable txnDate', { txnDate: '08/05/2020 14:00' }],
      ['a txnDate in the future', { txnDate: istString(new Date(Date.now() + 3_600_000)) }],
      ['a txnDate from before the order existed', { txnDate: istString(new Date(Date.now() - 86_400_000)) }],
      ['a different orderId in the answer', { echoedOrderId: 'ORDSOMEONEELSE' }],
      ['a different merchant id in the answer', { echoedMid: 'OTHERMID' }],
      ['a failed transaction', { status: 'TXN_FAILURE' }],
    ];
    it.each(rejected)('does not pay with %s', async (_name, options) => {
      const a = await startedOrder();
      mock.complete(a.orderNo, options);
      expect((await view(a.orderNo).expect(200)).body.status).toBe('pending');
      expect((await orderOf(a.orderNo)).providerTxnId).toBeNull();
    });

    it('stays pending while Paytm has no record or the payment is pending', async () => {
      const a = await startedOrder();
      expect((await view(a.orderNo).expect(200)).body.status).toBe('pending');
      mock.orders.delete(a.orderNo);
      await allowRecheck(a.orderNo);
      expect((await view(a.orderNo).expect(200)).body.status).toBe('pending');
    });

    it.each(['timeout', 'network', 'http500', 'badjson'] as const)(
      'stays pending without crashing or logging secrets when Paytm fails (%s)',
      async (mode) => {
        const a = await startedOrder();
        mock.complete(a.orderNo);
        mock.failNext = { on: '/v3/order/status', mode };
        const output = captureOutput();
        try {
          expect((await view(a.orderNo).expect(200)).body.status).toBe('pending');
        } finally {
          output.restore();
        }
        expect(output.text()).not.toContain(LEAK_MARKER);
        await allowRecheck(a.orderNo);
        expect((await view(a.orderNo).expect(200)).body.status).toBe('paid');
      },
    );

    it('parses txnDate strictly', () => {
      expect(parsePaytmDate('2020-05-05 14:00:28')?.toISOString()).toBe('2020-05-05T08:30:28.000Z');
      expect(parsePaytmDate('2020-05-05T14:00:28')?.toISOString()).toBe('2020-05-05T08:30:28.000Z');
      expect(parsePaytmDate('2020-05-05 14:00:28.0')?.toISOString()).toBe('2020-05-05T08:30:28.000Z');
      for (const bad of ['', 'x', '2020-13-45 99:99:99', '05-05-2020 14:00:28', '2020-05-05 14:00:28.', undefined, 5]) {
        expect(parsePaytmDate(bad)).toBeNull();
      }
    });
  });

  describe('browser callback: POST /v1/callbacks/paytm_pg/:token', () => {
    it('verifies the checksum, confirms with the status API, pays once and sends the browser back', async () => {
      const a = await startedOrder();
      mock.complete(a.orderNo);
      await callback(a.token, paytmCallbackForm(a.orderNo)).expect(303).expect('Location', returnUrl(a.orderNo));
      expect(mock.statusRequests()).toHaveLength(1);
      expect((await orderOf(a.orderNo)).status).toBe('PAID');
    });

    it('does nothing new on a replay', async () => {
      const a = await startedOrder();
      mock.complete(a.orderNo);
      await callback(a.token, paytmCallbackForm(a.orderNo)).expect(303);
      const first = await orderOf(a.orderNo);
      await callback(a.token, paytmCallbackForm(a.orderNo)).expect(303);
      expect(mock.statusRequests()).toHaveLength(1);
      expect(await orderOf(a.orderNo)).toMatchObject({
        status: 'PAID',
        paidAt: first.paidAt,
        updatedAt: first.updatedAt,
      });
    });

    it('pays once when identical callbacks arrive in parallel', async () => {
      const a = await startedOrder();
      mock.complete(a.orderNo);
      const spy = jest.spyOn(evidence, 'apply');
      const responses = await Promise.all(
        Array.from({ length: 6 }, () => callback(a.token, paytmCallbackForm(a.orderNo))),
      );
      expect(responses.every((r) => r.status === 303)).toBe(true);
      const outcomes = await Promise.all(spy.mock.results.map((r) => r.value as Promise<{ outcome: string }>));
      spy.mockRestore();
      expect(outcomes.filter((o) => o.outcome === 'paid')).toHaveLength(1);
    });

    it('never trusts the posted STATUS: the form says TXN_SUCCESS but Paytm says pending', async () => {
      const a = await startedOrder();
      await callback(a.token, paytmCallbackForm(a.orderNo, { STATUS: 'TXN_SUCCESS' })).expect(303);
      expect((await orderOf(a.orderNo)).status).toBe('PENDING');
    });

    it('rejects a bad, missing or foreign checksum with 401 and no side effects', async () => {
      const a = await startedOrder();
      const theirs = await merchant();
      mock.complete(a.orderNo);
      const good = paytmCallbackForm(a.orderNo);

      await callback(a.token, { ...good, TXNAMOUNT: '1.00' }).expect(401); // changed after signing
      await callback(a.token, { ...good, CHECKSUMHASH: paytmChecksum('other', PAYTM_CREDS.merchant_key) }).expect(401);
      await callback(a.token, { ...good, CHECKSUMHASH: 'garbage' }).expect(401);
      const { CHECKSUMHASH: _dropped, ...unsigned } = good;
      await callback(a.token, unsigned).expect(401);
      await callback(a.token, paytmCallbackForm(a.orderNo, {}, 'some-other-key-1')).expect(401); // signed with another key
      // Valid checksum for our key but another merchant's MID.
      await callback(a.token, paytmCallbackForm(a.orderNo, { MID: 'SOMEONEELSEMID' })).expect(401);
      void theirs;
      expect(mock.statusRequests()).toHaveLength(0);
      expect((await orderOf(a.orderNo)).status).toBe('PENDING');
    });

    it('does not accept a JSON webhook body (that format is not supported)', async () => {
      const a = await startedOrder();
      await request(server())
        .post(`/v1/callbacks/paytm_pg/${a.token}`)
        .send({ head: { signature: 'x' }, body: { orderId: a.orderNo, resultInfo: { resultStatus: 'TXN_SUCCESS' } } })
        .expect(401);
    });

    it('answers unknown tokens and wrong providers with the same 401', async () => {
      const a = await startedOrder();
      const form = paytmCallbackForm(a.orderNo);
      const unknown = await callback('x'.repeat(32), form).expect(401);
      const wrongProvider = await callback(a.token, form, 'razorpay').expect(401);
      // request_id is new on every response; the rest must match.
      expect({ ...wrongProvider.body, request_id: undefined }).toEqual({ ...unknown.body, request_id: undefined });
    });

    it("cannot pay another merchant's order, and gives the same answer for unknown orders", async () => {
      const mine = await startedOrder();
      const theirs = await merchant();
      mock.complete(mine.orderNo);
      // Authentic for THEIR account (same fake key in tests), but naming MY order.
      await callback(theirs.token, paytmCallbackForm(mine.orderNo)).expect(303);
      await callback(theirs.token, paytmCallbackForm('ORDAAAAAAAAAAAAAAAA2')).expect(303);
      expect(mock.statusRequests()).toHaveLength(0);
      expect((await orderOf(mine.orderNo)).status).toBe('PENDING');
    });

    it('records a late payment for an expired order and flags a cancelled one', async () => {
      const late = await startedOrder();
      await prisma.order.update({
        where: { orderNo: late.orderNo },
        data: { status: 'EXPIRED', expiresAt: new Date(Date.now() - 60_000) },
      });
      mock.complete(late.orderNo);
      await callback(late.token, paytmCallbackForm(late.orderNo)).expect(303);
      expect((await orderOf(late.orderNo)).status).toBe('PAID');
      expect(await prisma.auditLog.count({ where: { action: 'order.late_payment' } })).toBe(1);

      const cancelled = await startedOrder();
      await prisma.order.update({ where: { orderNo: cancelled.orderNo }, data: { status: 'CANCELLED' } });
      mock.complete(cancelled.orderNo);
      await callback(cancelled.token, paytmCallbackForm(cancelled.orderNo)).expect(303);
      expect((await orderOf(cancelled.orderNo)).status).toBe('CANCELLED');
      expect(await prisma.auditLog.count({ where: { action: 'order.paid_after_cancel' } })).toBe(1);
    });
  });

  describe('refund API calls', () => {
    const ctx = async (orderNo: string) => {
      const order = await prisma.order.findUniqueOrThrow({ where: { orderNo }, include: { paymentAccount: true } });
      return app.get(ProviderGatewayService).context(order);
    };
    const refundRequest = (amountPaise: bigint) => ({ id: crypto.randomUUID(), amountPaise, reason: null });

    async function paidOrder() {
      const a = await startedOrder();
      mock.complete(a.orderNo);
      await view(a.orderNo).expect(200); // records Paytm's TXNID on the order
      return a;
    }

    it('sends the documented signed refund request and maps the status answers', async () => {
      const a = await paidOrder();
      const { provider, providerOrder, account } = await ctx(a.orderNo);
      const refund = refundRequest(10_050n);

      const created = await provider.refund(providerOrder, refund, account);
      expect(created).toMatchObject({ status: 'pending', providerRefundId: expect.stringMatching(/^PRF/) as string });
      const sent = mock.requests.find((r) => r.url.endsWith('/refund/apply'))!;
      expect(sent.url).toBe('https://securegw-stage.paytmpayments.in/refund/apply');
      expect((JSON.parse(sent.body!) as { body: unknown }).body).toEqual({
        mid: PAYTM_CREDS.merchant_id,
        txnType: 'REFUND',
        orderId: a.orderNo,
        txnId: `PAYTM_TXN_${a.orderNo}`,
        refId: refund.id.replace(/-/g, ''),
        refundAmount: '100.50',
      });

      const refId = refund.id.replace(/-/g, '');
      expect((await provider.checkRefund(providerOrder, refund, account)).status).toBe('pending');
      mock.settleRefund(refId, 'TXN_SUCCESS', '10');
      expect((await provider.checkRefund(providerOrder, refund, account)).status).toBe('processed');
      mock.settleRefund(refId, 'TXN_FAILURE', '602');
      expect((await provider.checkRefund(providerOrder, refund, account)).status).toBe('failed');
    });

    it('only calls a refund failed for the codes Paytm documents as a refusal; "already raised" and friends stay pending', async () => {
      const a = await paidOrder();
      const { provider, providerOrder, account } = await ctx(a.orderNo);
      const refund = refundRequest(10_000n);
      const apply = async (status: string, code: string) => {
        mock.forceRefundResult = { status, code };
        try {
          return await provider.refund(providerOrder, refund, account);
        } finally {
          mock.forceRefundResult = null;
        }
      };

      // On /refund/apply these TXN_FAILURE answers mean the refund exists or may exist: NOT a failure.
      for (const code of ['617', '626', '628', '629', '652', '612', '999']) {
        expect((await apply('TXN_FAILURE', code)).status).toBe('pending');
      }
      expect((await apply('PENDING', '601')).status).toBe('pending');
      expect((await apply('PENDING', '501')).status).toBe('pending');
      expect((await apply('TXN_SUCCESS', '10')).status).toBe('processed');
      // Documented refusals.
      for (const code of ['600', '607', '619', '627', '635', '640', '659', '670']) {
        expect((await apply('TXN_FAILURE', code)).status).toBe('failed');
      }
      // Wrong credentials are an error, not a refund result.
      for (const code of ['330', '335', '328']) await expect(apply('TXN_FAILURE', code)).rejects.toThrow();
    });

    it('reads the refund status codes: not found only for 631, failed only for documented codes', async () => {
      const a = await paidOrder();
      const { provider, providerOrder, account } = await ctx(a.orderNo);
      const refund = refundRequest(10_000n);
      const check = async (status: string, code: string) => {
        mock.forceRefundResult = { status, code };
        try {
          return await provider.checkRefund(providerOrder, refund, account);
        } finally {
          mock.forceRefundResult = null;
        }
      };
      expect(await check('TXN_FAILURE', '631')).toMatchObject({ status: 'pending', notFound: true });
      for (const code of ['602', '620', '663', '667', '669']) {
        expect(await check('TXN_FAILURE', code)).toMatchObject({ status: 'failed' });
      }
      // Anything else (an unknown code, a system error) is not a verdict about the refund.
      for (const code of ['999', '501', '652']) {
        const result = await check('TXN_FAILURE', code);
        expect(result.status).toBe('pending');
        expect(result.notFound).toBeUndefined();
      }
      expect(await check('PENDING', '601')).toMatchObject({ status: 'pending' });
      expect(await check('TXN_SUCCESS', '10')).toMatchObject({ status: 'processed' });
      await expect(check('TXN_FAILURE', '330')).rejects.toThrow();
    });

    it('reports a refusal as failed, an unknown refund as pending, and an outage as an error', async () => {
      const a = await paidOrder();
      const { provider, providerOrder, account } = await ctx(a.orderNo);

      expect((await provider.refund(providerOrder, refundRequest(60_000n), account)).status).toBe('failed'); // above 499.00
      expect((await provider.checkRefund(providerOrder, refundRequest(100n), account)).status).toBe('pending'); // 631
      mock.failNext = { on: '/refund/apply', mode: 'http500' };
      await expect(provider.refund(providerOrder, refundRequest(10_000n), account)).rejects.toThrow();
    });
  });

  it('never writes Paytm credentials to the logs', async () => {
    const output = captureOutput();
    try {
      const a = await startedOrder();
      mock.complete(a.orderNo);
      await callback(a.token, paytmCallbackForm(a.orderNo)).expect(303);
      await callback(a.token, { ...paytmCallbackForm(a.orderNo), CHECKSUMHASH: 'bad' }).expect(401);
      mock.failNext = { on: 'initiateTransaction', mode: 'http500' };
      await start(await newOrder(await merchant())).expect(502);
    } finally {
      output.restore();
    }
    expect(output.text()).not.toContain(LEAK_MARKER);
  });
});
