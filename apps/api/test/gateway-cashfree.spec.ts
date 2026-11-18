import { createHmac } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { parseCashfreeTime, rupeesNumberToPaise, CashfreeProvider } from '../src/providers/cashfree/cashfree.provider';
import { PaymentEvidenceService } from '../src/providers/payment-evidence.service';
import { ProviderGatewayService } from '../src/providers/provider-gateway.service';
import { ProviderHttpClient } from '../src/providers/provider-http.client';
import type { PrismaService } from '../src/prisma/prisma.service';
import { CF_CREDS, CashfreeMock, cashfreeWebhook, type CfPayOptions } from './cashfree-mock';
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
  withoutRequestId,
} from './helpers';

describe('Cashfree', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let evidence: PaymentEvidenceService;
  const mock = new CashfreeMock();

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
    mock.refunds = [];
    mock.createAmountDelta = 0;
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
    const account = await createGatewayAccount(app, owner.token, 'cashfree', { test_mode: testMode });
    return { owner, key, account, token: account.callback_url.split('/').pop() as string };
  }

  async function newOrder(m: Awaited<ReturnType<typeof merchant>>, amount = '499', extra: object = {}) {
    const res = await asKey(request(server()).post('/v1/orders'), m.key)
      .send({ amount, client_order_id: `c-${Math.random().toString(36).slice(2)}`, ...extra })
      .expect(201);
    return res.body.order_no as string;
  }

  async function startedOrder(testMode = true) {
    const m = await merchant(testMode);
    const orderNo = await newOrder(m);
    await start(orderNo).expect(200);
    return { ...m, orderNo };
  }

  const sendWebhook = (
    token: string,
    hook: { body: string; headers: Record<string, string> },
    headers: Record<string, string> = hook.headers,
  ) => {
    let req = request(server()).post(`/v1/callbacks/cashfree/${token}`).set('Content-Type', 'application/json');
    for (const [name, value] of Object.entries(headers)) req = req.set(name, value);
    return req.send(hook.body);
  };

  describe('amount and time parsing', () => {
    it('converts rupee numbers to paise without rounding', () => {
      expect(rupeesNumberToPaise(499)).toBe(49900n);
      expect(rupeesNumberToPaise(10.01)).toBe(1001n);
      expect(rupeesNumberToPaise(0.1)).toBe(10n);
      expect(rupeesNumberToPaise(1234.5)).toBe(123450n);
      for (const bad of [10.015, 0.1 + 0.2, -1, NaN, Infinity, '499', null, undefined, 1e15]) {
        expect(rupeesNumberToPaise(bad)).toBeNull();
      }
    });

    it('parses only ISO times that carry an offset', () => {
      expect(parseCashfreeTime('2021-07-23T12:18:59+05:30')?.toISOString()).toBe('2021-07-23T06:48:59.000Z');
      expect(parseCashfreeTime('2021-07-23T12:18:59Z')?.toISOString()).toBe('2021-07-23T12:18:59.000Z');
      for (const bad of [
        '',
        'x',
        '2021-07-23 12:18:59',
        '2021-07-23T12:18:59',
        '2021-13-45T99:99:99+05:30',
        5,
        undefined,
      ]) {
        expect(parseCashfreeTime(bad)).toBeNull();
      }
    });
  });

  describe('create order + SDK checkout', () => {
    it('sends the documented order request to the sandbox and returns the SDK checkout', async () => {
      const m = await merchant(true);
      const orderNo = await newOrder(m);
      const res = await start(orderNo).expect(200);

      const sent = mock.createRequests()[0];
      expect(sent.url).toBe('https://sandbox.cashfree.com/pg/orders');
      expect(sent.headers).toMatchObject({
        'x-client-id': CF_CREDS.client_id,
        'x-api-version': '2026-01-01',
      });
      expect(sent.body).toContain('"order_amount":499.00,');
      const body = JSON.parse(sent.body!) as Record<string, unknown>;
      expect(body).toMatchObject({
        order_id: orderNo,
        order_currency: 'INR',
        customer_details: { customer_id: `CUST_${orderNo}` },
        order_meta: { return_url: `https://pay.test/pay/${orderNo}?returned=1`, notify_url: m.account.callback_url },
        order_expiry_time: (await orderOf(orderNo)).expiresAt.toISOString(),
      });

      expect(res.body.checkout).toEqual({
        type: 'cashfree_sdk',
        mode: 'sandbox',
        payment_session_id: expect.stringMatching(/^session_/) as string,
      });
      expect(JSON.stringify(res.body)).not.toContain(CF_CREDS.client_secret);
    });

    it('uses the production host and mode when test mode is off', async () => {
      const m = await merchant(false);
      const res = await start(await newOrder(m)).expect(200);
      expect(mock.createRequests()[0].url).toBe('https://api.cashfree.com/pg/orders');
      expect(res.body.checkout.mode).toBe('production');
    });

    it('writes the exact amount as a two-decimal number', async () => {
      const m = await merchant();
      await start(await newOrder(m, '1234.5')).expect(200);
      expect(mock.createRequests()[0].body).toContain('"order_amount":1234.50,');
    });

    it('sends the customer phone to Cashfree only when the merchant gave one, and never name or email', async () => {
      const m = await merchant();
      await start(await newOrder(m)).expect(200);
      const plain = JSON.parse(mock.createRequests()[0].body!) as { customer_details: Record<string, string> };
      expect(plain.customer_details).not.toHaveProperty('customer_phone');

      const withCustomer = await newOrder(m, '10', {
        customer_name: 'Asha Rao',
        customer_email: 'asha@example.com',
        customer_mobile: '+919876543210',
      });
      const res = await start(withCustomer).expect(200);
      const sent = mock.createRequests()[1].body!;
      expect(JSON.parse(sent).customer_details).toEqual({
        customer_id: `CUST_${withCustomer}`,
        customer_phone: '+919876543210',
      });
      for (const secret of ['Asha', 'asha@example.com', '9876543210']) {
        expect(JSON.stringify(res.body)).not.toContain(secret); // the PUBLIC response never carries customer data
      }
      expect(sent).not.toContain('asha@example.com');
    });

    it('creates one Cashfree order when many customers open the page together, and reuses it later', async () => {
      const m = await merchant();
      const orderNo = await newOrder(m);
      const responses = await Promise.all(Array.from({ length: 6 }, () => start(orderNo)));
      expect(responses.every((r) => r.status === 200)).toBe(true);
      expect(mock.createRequests()).toHaveLength(1);
      expect((await start(orderNo).expect(200)).body).toEqual(responses[0].body);
      expect(mock.createRequests()).toHaveLength(1);
    });

    it.each(['timeout', 'network', 'http500', 'badjson'] as const)(
      'answers 502 and leaves the order usable when Cashfree fails (%s)',
      async (mode) => {
        const m = await merchant();
        const orderNo = await newOrder(m);
        mock.failNext = { on: '/pg/orders', mode };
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

    it('recovers when Cashfree created the order but the answer was lost (reads the order back, no second order)', async () => {
      const m = await merchant();
      const orderNo = await newOrder(m);
      mock.loseNextCreateAnswer = true;
      await start(orderNo).expect(502); // timeout, nothing stored on our side
      expect(mock.orders.has(orderNo)).toBe(true); // ...but Cashfree has the order

      const res = await start(orderNo).expect(200);
      expect(res.body.checkout).toEqual({
        type: 'cashfree_sdk',
        mode: 'sandbox',
        payment_session_id: mock.orders.get(orderNo)!.sessionId,
      });
      expect(mock.orders.size).toBe(1);
      expect(mock.requests.filter((r) => r.method === 'GET' && r.url.endsWith(`/pg/orders/${orderNo}`))).toHaveLength(
        1,
      );
    });

    it('does not reuse an existing Cashfree order whose amount differs from ours', async () => {
      const m = await merchant();
      const orderNo = await newOrder(m);
      mock.loseNextCreateAnswer = true;
      await start(orderNo).expect(502);
      mock.orders.get(orderNo)!.amount = 1; // an order with our id but another amount
      await start(orderNo).expect(502);
      expect((await orderOf(orderNo)).providerCheckout).toBeNull();
    });

    it('does not read an order back when the credentials are wrong', async () => {
      const m = await merchant();
      const orderNo = await newOrder(m);
      await request(server())
        .patch(`/v1/merchant/payment-accounts/${m.account.id}`)
        .set('Authorization', `Bearer ${m.owner.token}`)
        .send({ credentials: { ...CF_CREDS, client_secret: 'a-different-secret' } })
        .expect(200);
      await start(orderNo).expect(502);
      expect((await orderOf(orderNo)).providerCheckout).toBeNull();
    });

    it('answers 502 when Cashfree refuses the credentials', async () => {
      const m = await merchant();
      await request(server())
        .patch(`/v1/merchant/payment-accounts/${m.account.id}`)
        .set('Authorization', `Bearer ${m.owner.token}`)
        .send({ credentials: { ...CF_CREDS, client_secret: 'a-different-secret' } })
        .expect(200);
      await start(await newOrder(m)).expect(502);
    });

    it('does not use a Cashfree order whose amount differs from ours', async () => {
      const m = await merchant();
      const orderNo = await newOrder(m);
      mock.createAmountDelta = 0.01;
      await start(orderNo).expect(502);
      expect((await orderOf(orderNo)).providerCheckout).toBeNull();
    });

    it('does not create a second Cashfree order once the first session is stored', async () => {
      const a = await startedOrder();
      const saved = (await orderOf(a.orderNo)).providerCheckout as Record<string, unknown>;
      await prisma.order.update({
        where: { orderNo: a.orderNo },
        data: { providerCheckout: { ...saved, validUntil: new Date(Date.now() - 1000).toISOString() } },
      });
      await start(a.orderNo).expect(409); // a lapsed session is never replaced (same order_id cannot be created twice)
      expect(mock.createRequests()).toHaveLength(1);
    });
  });

  describe('payment status', () => {
    it('marks the order paid from a successful payment and keeps no customer data', async () => {
      const a = await startedOrder();
      const completedAt = new Date(Date.now() - 30_000);
      const payment = mock.pay(a.orderNo, { completedAt });

      expect((await view(a.orderNo).expect(200)).body.status).toBe('paid');
      const order = await orderOf(a.orderNo);
      expect(order).toMatchObject({
        status: 'PAID',
        verifiedBy: 'PROVIDER',
        providerTxnId: payment.cf_payment_id,
        utr: null, // bank_reference is not documented as a UTR
      });
      expect(Math.abs(order.paidAt!.getTime() - completedAt.getTime())).toBeLessThan(2000);

      expect(mock.paymentsRequests()[0].url).toBe(`https://sandbox.cashfree.com/pg/orders/${a.orderNo}/payments`);
      const stored = JSON.stringify(order.providerResponse);
      for (const secret of [CF_CREDS.client_secret, 'LEAKCHECK-customer', 'P78112898712']) {
        expect(stored).not.toContain(secret);
      }
    });

    const rejected: [string, CfPayOptions][] = [
      ['an amount one paisa higher', { amount: 499.01 }],
      ['an amount one paisa lower', { amount: 498.99 }],
      ['an amount with extra decimals', { amount: 499.001 }],
      ['another currency', { currency: 'USD' }],
      ['a FAILED payment', { status: 'FAILED' }],
      ['a PENDING payment', { status: 'PENDING' }],
      ['a USER_DROPPED payment', { status: 'USER_DROPPED' }],
      ['a NOT_ATTEMPTED payment', { status: 'NOT_ATTEMPTED' }],
      ['a VOID payment', { status: 'VOID' }],
      ['a CANCELLED payment', { status: 'CANCELLED' }],
      ['an unknown payment status', { status: 'SOMETHING_NEW' }],
      ['a payment that is not captured', { isCaptured: false }],
      ['no payment_completion_time', { completedAt: null }],
      ['a completion time in the future', { completedAt: new Date(Date.now() + 3_600_000) }],
      ['a completion time from before the order existed', { completedAt: new Date(Date.now() - 86_400_000) }],
      ['a payment that belongs to another order id', { onOrder: 'ORDSOMEONEELSE' }],
    ];
    it.each(rejected)('does not pay with %s', async (_name, options) => {
      const a = await startedOrder();
      mock.pay(a.orderNo, options);
      expect((await view(a.orderNo).expect(200)).body.status).toBe('pending');
      expect((await orderOf(a.orderNo)).providerTxnId).toBeNull();
    });

    it('pays with the successful payment even when failed attempts came first', async () => {
      const a = await startedOrder();
      mock.pay(a.orderNo, { status: 'FAILED' });
      mock.pay(a.orderNo, { status: 'USER_DROPPED' });
      const good = mock.pay(a.orderNo);
      expect((await view(a.orderNo).expect(200)).body.status).toBe('paid');
      expect((await orderOf(a.orderNo)).providerTxnId).toBe(good.cf_payment_id);
    });

    it('uses the oldest successful payment when there are two, whatever order they are listed in', async () => {
      const a = await startedOrder();
      mock.pay(a.orderNo, { completedAt: new Date(Date.now() - 10_000) }); // the newer one is listed first
      const older = mock.pay(a.orderNo, { completedAt: new Date(Date.now() - 60_000) });
      expect((await view(a.orderNo).expect(200)).body.status).toBe('paid');
      expect((await orderOf(a.orderNo)).providerTxnId).toBe(older.cf_payment_id);
    });

    it('pays once and flags a second successful payment as a duplicate for the merchant to refund', async () => {
      const a = await startedOrder();
      const first = mock.pay(a.orderNo, { completedAt: new Date(Date.now() - 60_000) });
      const second = mock.pay(a.orderNo, { completedAt: new Date(Date.now() - 10_000) });
      expect((await view(a.orderNo).expect(200)).body.status).toBe('paid');
      const order = await orderOf(a.orderNo);
      expect(order.providerTxnId).toBe(first.cf_payment_id);
      const audit = await prisma.auditLog.findMany({ where: { action: 'order.duplicate_payment' } });
      expect(audit).toHaveLength(1);
      expect(audit[0].metadata).toMatchObject({ providerTxnId: second.cf_payment_id });
      // Asking again does not pile up more audit rows.
      await allowRecheck(a.orderNo);
      await prisma.order.update({ where: { orderNo: a.orderNo }, data: { status: 'PENDING', providerTxnId: null } });
      await view(a.orderNo).expect(200);
      expect(await prisma.auditLog.count({ where: { action: 'order.duplicate_payment' } })).toBe(1);
    });

    it('is not blocked by a successful payment without a completion time', async () => {
      const a = await startedOrder();
      mock.pay(a.orderNo, { completedAt: null, id: 'cf_no_time' }); // listed first, never acceptable
      const good = mock.pay(a.orderNo);
      expect((await view(a.orderNo).expect(200)).body.status).toBe('paid');
      expect((await orderOf(a.orderNo)).providerTxnId).toBe(good.cf_payment_id);
    });

    it('stays pending while there are no payments, or Cashfree has no such order', async () => {
      const a = await startedOrder();
      expect((await view(a.orderNo).expect(200)).body.status).toBe('pending');
      mock.orders.delete(a.orderNo);
      await allowRecheck(a.orderNo);
      expect((await view(a.orderNo).expect(200)).body.status).toBe('pending');
    });

    it.each(['timeout', 'network', 'http500', 'badjson'] as const)(
      'stays pending without crashing or logging secrets when Cashfree fails (%s)',
      async (mode) => {
        const a = await startedOrder();
        mock.pay(a.orderNo);
        mock.failNext = { on: '/payments', mode };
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
  });

  describe('webhook: POST /v1/callbacks/cashfree/:token', () => {
    it('verifies the signature, confirms with the payments API and pays once (replays do nothing)', async () => {
      const a = await startedOrder();
      mock.pay(a.orderNo);
      const hook = cashfreeWebhook('PAYMENT_SUCCESS_WEBHOOK', a.orderNo);
      const res = await sendWebhook(a.token, hook).expect(200);
      expect(res.body).toEqual({ received: true });
      expect(mock.paymentsRequests()).toHaveLength(1);
      expect((await orderOf(a.orderNo)).status).toBe('PAID');

      const first = await orderOf(a.orderNo);
      await sendWebhook(a.token, hook).expect(200); // at-least-once delivery
      expect(mock.paymentsRequests()).toHaveLength(1); // a paid order is not asked about again
      expect(await orderOf(a.orderNo)).toMatchObject({ paidAt: first.paidAt, updatedAt: first.updatedAt });
    });

    it('pays once when the same webhook arrives in parallel', async () => {
      const a = await startedOrder();
      mock.pay(a.orderNo);
      const hook = cashfreeWebhook('PAYMENT_SUCCESS_WEBHOOK', a.orderNo);
      const spy = jest.spyOn(evidence, 'apply');
      await Promise.all(Array.from({ length: 6 }, () => sendWebhook(a.token, hook).expect(200)));
      const outcomes = await Promise.all(spy.mock.results.map((r) => r.value as Promise<{ outcome: string }>));
      spy.mockRestore();
      expect(outcomes.filter((o) => o.outcome === 'paid')).toHaveLength(1);
    });

    it('never trusts the event body: a signed success event with no successful payment stays pending', async () => {
      const a = await startedOrder();
      await sendWebhook(a.token, cashfreeWebhook('PAYMENT_SUCCESS_WEBHOOK', a.orderNo)).expect(200);
      expect((await orderOf(a.orderNo)).status).toBe('PENDING');
    });

    it('rejects a bad, tampered or wrongly keyed signature with 401 and no side effects', async () => {
      const a = await startedOrder();
      mock.pay(a.orderNo);
      const good = cashfreeWebhook('PAYMENT_SUCCESS_WEBHOOK', a.orderNo);
      const other = cashfreeWebhook('PAYMENT_SUCCESS_WEBHOOK', a.orderNo, { secret: 'some-other-secret' });
      // Signed over the body alone, without the timestamp in front: not the documented scheme.
      const bodyOnly = createHmac('sha256', CF_CREDS.client_secret).update(good.body).digest('base64');

      await sendWebhook(a.token, good, { ...good.headers, 'x-webhook-signature': 'garbage' }).expect(401);
      await sendWebhook(a.token, good, { ...good.headers, 'x-webhook-signature': '' }).expect(401);
      // The timestamp is part of the signed text.
      await sendWebhook(a.token, good, { ...good.headers, 'x-webhook-timestamp': '1617695238078' }).expect(401);
      await sendWebhook(a.token, { ...good, body: good.body.replace('499', '1') }).expect(401); // changed after signing
      await sendWebhook(a.token, other).expect(401);
      await sendWebhook(a.token, {
        body: good.body,
        headers: { 'x-webhook-timestamp': good.headers['x-webhook-timestamp'] },
      }).expect(401);
      await sendWebhook(a.token, {
        body: good.body,
        headers: { 'x-webhook-signature': good.headers['x-webhook-signature'] },
      }).expect(401);
      await sendWebhook(a.token, { body: good.body, headers: {} }).expect(401);
      await sendWebhook(a.token, good, { ...good.headers, 'x-webhook-signature': bodyOnly }).expect(401);
      expect(mock.paymentsRequests()).toHaveLength(0);
      expect((await orderOf(a.orderNo)).status).toBe('PENDING');
    });

    it('rejects a body that was re-serialised after signing (the signature covers the raw bytes)', async () => {
      const a = await startedOrder();
      mock.pay(a.orderNo);
      const good = cashfreeWebhook('PAYMENT_SUCCESS_WEBHOOK', a.orderNo);
      await sendWebhook(a.token, { ...good, body: JSON.stringify(JSON.parse(good.body), null, 2) }).expect(401);
      expect(mock.paymentsRequests()).toHaveLength(0);
    });

    it('answers unknown tokens and wrong providers with the same 401', async () => {
      const a = await startedOrder();
      const hook = cashfreeWebhook('PAYMENT_SUCCESS_WEBHOOK', a.orderNo);
      const unknown = await request(server())
        .post(`/v1/callbacks/cashfree/${'x'.repeat(32)}`)
        .set('Content-Type', 'application/json')
        .set(hook.headers)
        .send(hook.body)
        .expect(401);
      const wrongProvider = await request(server())
        .post(`/v1/callbacks/razorpay/${a.token}`)
        .set('Content-Type', 'application/json')
        .set(hook.headers)
        .send(hook.body)
        .expect(401);
      expect(withoutRequestId(wrongProvider.body)).toEqual(withoutRequestId(unknown.body));
    });

    it('acknowledges other signed events without asking Cashfree anything', async () => {
      const a = await startedOrder();
      for (const type of ['PAYMENT_FAILED_WEBHOOK', 'PAYMENT_USER_DROPPED_WEBHOOK', 'REFUND_STATUS_WEBHOOK']) {
        await sendWebhook(a.token, cashfreeWebhook(type, a.orderNo)).expect(200);
      }
      await sendWebhook(a.token, cashfreeWebhook('PAYMENT_SUCCESS_WEBHOOK', null)).expect(200); // no order id in the event
      expect(mock.paymentsRequests()).toHaveLength(0);
    });

    it("cannot pay another merchant's order, and answers the same for unknown orders", async () => {
      const mine = await startedOrder();
      const theirs = await merchant();
      mock.pay(mine.orderNo);
      // Authentic for THEIR account (the tests share one fake secret), but naming MY order.
      const crossed = await sendWebhook(theirs.token, cashfreeWebhook('PAYMENT_SUCCESS_WEBHOOK', mine.orderNo)).expect(
        200,
      );
      const unknown = await sendWebhook(
        theirs.token,
        cashfreeWebhook('PAYMENT_SUCCESS_WEBHOOK', 'ORDNOSUCHORDER'),
      ).expect(200);
      expect(withoutRequestId(crossed.body)).toEqual(withoutRequestId(unknown.body));
      expect(mock.paymentsRequests()).toHaveLength(0);
      expect((await orderOf(mine.orderNo)).status).toBe('PENDING');
    });

    it('records a late payment for an expired order and flags a cancelled one', async () => {
      const late = await startedOrder();
      await prisma.order.update({
        where: { orderNo: late.orderNo },
        data: { status: 'EXPIRED', expiresAt: new Date(Date.now() - 60_000) },
      });
      mock.pay(late.orderNo);
      await sendWebhook(late.token, cashfreeWebhook('PAYMENT_SUCCESS_WEBHOOK', late.orderNo)).expect(200);
      expect((await orderOf(late.orderNo)).status).toBe('PAID');
      expect(await prisma.auditLog.count({ where: { action: 'order.late_payment' } })).toBe(1);

      const cancelled = await startedOrder();
      await prisma.order.update({ where: { orderNo: cancelled.orderNo }, data: { status: 'CANCELLED' } });
      mock.pay(cancelled.orderNo);
      await sendWebhook(cancelled.token, cashfreeWebhook('PAYMENT_SUCCESS_WEBHOOK', cancelled.orderNo)).expect(200);
      expect((await orderOf(cancelled.orderNo)).status).toBe('CANCELLED');
      expect(await prisma.auditLog.count({ where: { action: 'order.paid_after_cancel' } })).toBe(1);
    });

    it('does not pay an order that expired more than 24 hours ago, and leaves an audit row for follow-up', async () => {
      const a = await startedOrder();
      await prisma.order.update({
        where: { orderNo: a.orderNo },
        data: { status: 'EXPIRED', expiresAt: new Date(Date.now() - 25 * 3_600_000) },
      });
      mock.pay(a.orderNo);
      await sendWebhook(a.token, cashfreeWebhook('PAYMENT_SUCCESS_WEBHOOK', a.orderNo)).expect(200);
      expect((await orderOf(a.orderNo)).status).toBe('EXPIRED');
      expect(await prisma.auditLog.count({ where: { action: 'order.paid_after_expiry_window' } })).toBe(1);
    });

    it('rejects callbacks when the client secret is missing from the saved credentials', () => {
      const provider = app.get(CashfreeProvider);
      const hook = cashfreeWebhook('PAYMENT_SUCCESS_WEBHOOK', 'ORDX');
      const account = { id: 'a', testMode: true, callbackUrl: 'https://x.test', credentials: { client_id: 'c' } };
      expect(provider.verifyCallback(Buffer.from(hook.body), hook.headers, account).authentic).toBe(false);
    });
  });

  describe('refund API calls', () => {
    const ctx = async (orderNo: string) => {
      const order = await prisma.order.findUniqueOrThrow({ where: { orderNo }, include: { paymentAccount: true } });
      return app.get(ProviderGatewayService).context(order);
    };
    const refundRequest = (amountPaise: bigint) => ({ id: crypto.randomUUID(), amountPaise, reason: null });
    const plain = (id: string) => id.replace(/-/g, '');

    async function paidOrder() {
      const a = await startedOrder();
      mock.pay(a.orderNo);
      await view(a.orderNo).expect(200);
      return a;
    }

    it('sends the documented refund request (exact two-decimal amount) and maps the status answers', async () => {
      const a = await paidOrder();
      const { provider, providerOrder, account } = await ctx(a.orderNo);
      const refund = refundRequest(10_050n);

      const created = await provider.refund(providerOrder, refund, account);
      expect(created).toMatchObject({ status: 'pending', providerRefundId: expect.any(String) as string });
      const sent = mock.requests.find((r) => r.method === 'POST' && r.url.endsWith('/refunds'))!;
      expect(sent.url).toBe(`https://sandbox.cashfree.com/pg/orders/${a.orderNo}/refunds`);
      expect(sent.body).toContain('"refund_amount":100.50,');
      expect(JSON.parse(sent.body!)).toEqual({
        refund_amount: 100.5,
        refund_id: plain(refund.id),
        refund_speed: 'STANDARD',
      });

      expect((await provider.checkRefund(providerOrder, refund, account)).status).toBe('pending');
      for (const [cashfree, ours] of [
        ['SUCCESS', 'processed'],
        ['CANCELLED', 'failed'],
        ['REJECTED', 'failed'],
        ['ONHOLD', 'pending'],
        ['PENDING_APPROVAL', 'pending'],
        ['SOMETHING_NEW', 'pending'],
      ] as const) {
        mock.settleRefund(plain(refund.id), cashfree);
        expect((await provider.checkRefund(providerOrder, refund, account)).status).toBe(ours);
      }
    });

    it('finds the existing refund when a retry hits the duplicate refund id (no second refund)', async () => {
      const a = await paidOrder();
      const { provider, providerOrder, account } = await ctx(a.orderNo);
      const refund = refundRequest(10_000n);
      const first = await provider.refund(providerOrder, refund, account);
      const retry = await provider.refund(providerOrder, refund, account);
      expect(retry.providerRefundId).toBe(first.providerRefundId);
      expect(mock.refunds).toHaveLength(1);
    });

    it('reports an unknown refund as pending, and refusals and outages as errors', async () => {
      const a = await paidOrder();
      const { provider, providerOrder, account } = await ctx(a.orderNo);

      expect((await provider.checkRefund(providerOrder, refundRequest(100n), account)).status).toBe('pending');
      await expect(provider.refund(providerOrder, refundRequest(60_000n), account)).rejects.toThrow(); // above ₹499.00
      mock.failNext = { on: '/refunds', mode: 'http500' };
      await expect(provider.refund(providerOrder, refundRequest(10_000n), account)).rejects.toThrow();
      expect(mock.refunds).toHaveLength(0);
    });

    it('treats only a 404 as "refund not found"; other lookup failures are errors', async () => {
      const a = await paidOrder();
      const { provider, providerOrder, account } = await ctx(a.orderNo);
      const refund = refundRequest(10_000n);
      for (const mode of ['http429', 'http500'] as const) {
        mock.failNext = { on: '/refunds/', mode };
        await expect(provider.checkRefund(providerOrder, refund, account)).rejects.toThrow();
      }
      expect((await provider.checkRefund(providerOrder, refund, account)).status).toBe('pending'); // a real 404
    });

    it('does not accept a refund answer for a different amount or refund id', async () => {
      const a = await paidOrder();
      const { provider, providerOrder, account } = await ctx(a.orderNo);
      const refund = refundRequest(10_000n);
      await provider.refund(providerOrder, refund, account);
      mock.refunds[0].refund_amount = 50; // Cashfree "answers" with another amount
      await expect(provider.checkRefund(providerOrder, refund, account)).rejects.toThrow();
    });
  });

  it('never writes Cashfree credentials to the logs', async () => {
    const output = captureOutput();
    try {
      const a = await startedOrder();
      mock.pay(a.orderNo);
      await sendWebhook(a.token, cashfreeWebhook('PAYMENT_SUCCESS_WEBHOOK', a.orderNo)).expect(200);
      const bad = cashfreeWebhook('PAYMENT_SUCCESS_WEBHOOK', a.orderNo);
      await sendWebhook(a.token, bad, { ...bad.headers, 'x-webhook-signature': 'bad' }).expect(401);
      mock.failNext = { on: '/pg/orders', mode: 'http500' };
      await start(await newOrder(await merchant())).expect(502);
    } finally {
      output.restore();
    }
    expect(output.text()).not.toContain(LEAK_MARKER);
  });
});
