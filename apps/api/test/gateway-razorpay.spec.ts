import { createHmac } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PaymentEvidenceService } from '../src/providers/payment-evidence.service';
import { ProviderGatewayService } from '../src/providers/provider-gateway.service';
import { ProviderHttpClient } from '../src/providers/provider-http.client';
import { RazorpayProvider } from '../src/providers/razorpay/razorpay.provider';
import type { PrismaService } from '../src/prisma/prisma.service';
import { RZP_CREDS, RazorpayMock, checkoutCallbackForm, webhook, type RzpPayOptions } from './razorpay-mock';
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

describe('Razorpay', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let evidence: PaymentEvidenceService;
  const mock = new RazorpayMock();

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
  const razorpayOrderId = async (orderNo: string) =>
    ((await orderOf(orderNo)).providerCheckout as { internal: { razorpay_order_id: string } }).internal
      .razorpay_order_id;
  const allowRecheck = (orderNo: string) =>
    prisma.order.update({ where: { orderNo }, data: { lastCheckedAt: new Date(Date.now() - 60_000) } });

  async function merchant() {
    const owner = await signup(app);
    await approve(prisma, owner.merchantId);
    const key = await createKey(app, owner.token, 'live');
    const account = await createGatewayAccount(app, owner.token, 'razorpay');
    return { owner, key, account, token: account.callback_url.split('/').pop() as string };
  }

  async function newOrder(m: Awaited<ReturnType<typeof merchant>>, amount = '499', extra: object = {}) {
    const res = await asKey(request(server()).post('/v1/orders'), m.key)
      .send({ amount, client_order_id: `c-${Math.random().toString(36).slice(2)}`, ...extra })
      .expect(201);
    return res.body.order_no as string;
  }

  async function startedOrder() {
    const m = await merchant();
    const orderNo = await newOrder(m);
    await start(orderNo).expect(200);
    return { ...m, orderNo };
  }

  /** The customer's browser posting back from Razorpay's hosted checkout. */
  const browserCallback = (token: string, fields: Record<string, string>, provider = 'razorpay') =>
    request(server()).post(`/v1/callbacks/${provider}/${token}`).type('form').send(fields);
  const sendWebhook = (token: string, hook: { body: string; signature: string }, signature = hook.signature) =>
    request(server())
      .post(`/v1/callbacks/razorpay/${token}`)
      .set('Content-Type', 'application/json')
      .set('X-Razorpay-Signature', signature)
      .send(hook.body);
  const returnUrl = (orderNo: string) => `https://pay.test/pay/${orderNo}?returned=1`;

  describe('create order + hosted checkout form', () => {
    it('sends the documented order request with Basic auth and returns the hosted checkout form', async () => {
      const m = await merchant();
      const orderNo = await newOrder(m);
      const res = await start(orderNo).expect(200);

      const sent = mock.createRequests()[0];
      expect(sent.url).toBe('https://api.razorpay.com/v1/orders');
      expect(JSON.parse(sent.body!)).toEqual({
        amount: 49900,
        currency: 'INR',
        receipt: orderNo,
        notes: { order_no: orderNo },
      });

      const rzpId = await razorpayOrderId(orderNo);
      expect(rzpId).toBe(mock.byReceipt(orderNo).id);
      expect(res.body.checkout).toEqual({
        type: 'form',
        action: 'https://api.razorpay.com/v1/checkout/embedded',
        method: 'POST',
        fields: {
          key_id: RZP_CREDS.key_id,
          order_id: rzpId,
          amount: '49900',
          currency: 'INR',
          name: expect.any(String),
          description: `Order ${orderNo}`,
          callback_url: m.account.callback_url,
          cancel_url: returnUrl(orderNo),
        },
      });
      const text = JSON.stringify(res.body);
      expect(text).not.toContain(RZP_CREDS.key_secret);
      expect(text).not.toContain(RZP_CREDS.webhook_secret);
    });

    it('never puts customer details in the public checkout form or in the Razorpay request', async () => {
      const m = await merchant();
      const orderNo = await newOrder(m, '10', {
        customer_name: 'Asha Rao',
        customer_email: 'asha@example.com',
        customer_mobile: '+919876543210',
      });
      const res = await start(orderNo).expect(200);
      const text = JSON.stringify(res.body) + (mock.createRequests()[0].body ?? '');
      for (const secret of ['Asha', 'asha@example.com', '9876543210', 'prefill']) expect(text).not.toContain(secret);
    });

    it.each([
      ['a test-mode key on a live account', 'rzp_test_abc123', false],
      ['a live key on a test-mode account', 'rzp_live_abc123', true],
    ])('refuses %s and sends nothing to Razorpay', async (_name, keyId, testMode) => {
      const owner = await signup(app);
      await approve(prisma, owner.merchantId);
      const key = await createKey(app, owner.token, 'live');
      await createGatewayAccount(app, owner.token, 'razorpay', {
        test_mode: testMode,
        credentials: { ...RZP_CREDS, key_id: keyId },
      });
      const orderNo = await newOrder({ key } as Awaited<ReturnType<typeof merchant>>);
      await start(orderNo).expect(502);
      expect(mock.requests).toHaveLength(0);
    });

    it('sends the exact amount in paise', async () => {
      const m = await merchant();
      await start(await newOrder(m, '1234.5')).expect(200);
      expect((JSON.parse(mock.createRequests()[0].body!) as { amount: number }).amount).toBe(123450);
    });

    it('creates one Razorpay order when many customers open the page together, and reuses it later', async () => {
      const m = await merchant();
      const orderNo = await newOrder(m);
      const responses = await Promise.all(Array.from({ length: 6 }, () => start(orderNo)));
      expect(responses.every((r) => r.status === 200)).toBe(true);
      expect(mock.createRequests()).toHaveLength(1);
      expect((await start(orderNo).expect(200)).body).toEqual(responses[0].body);
      expect(mock.createRequests()).toHaveLength(1);
    });

    it.each(['timeout', 'network', 'http500', 'badjson'] as const)(
      'answers 502 and leaves the order usable when Razorpay fails (%s)',
      async (mode) => {
        const m = await merchant();
        const orderNo = await newOrder(m);
        mock.failNext = { on: '/v1/orders', mode };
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

    it('answers 502 when Razorpay refuses the keys', async () => {
      const m = await merchant();
      await request(server())
        .patch(`/v1/merchant/payment-accounts/${m.account.id}`)
        .set('Authorization', `Bearer ${m.owner.token}`)
        .send({ credentials: { ...RZP_CREDS, key_secret: 'a-different-secret' } })
        .expect(200);
      await start(await newOrder(m)).expect(502);
    });

    it('does not use a Razorpay order whose amount differs from ours', async () => {
      const m = await merchant();
      const orderNo = await newOrder(m);
      mock.createAmountDelta = 1;
      await start(orderNo).expect(502);
      expect((await orderOf(orderNo)).providerCheckout).toBeNull();
    });
  });

  describe('payment status', () => {
    it('marks the order paid from a captured payment and keeps no customer data', async () => {
      const a = await startedOrder();
      const paidAt = new Date(Date.now() - 30_000);
      const payment = mock.pay(a.orderNo, { createdAt: paidAt });

      expect((await view(a.orderNo).expect(200)).body.status).toBe('paid');
      const order = await orderOf(a.orderNo);
      expect(order).toMatchObject({
        status: 'PAID',
        verifiedBy: 'PROVIDER',
        providerTxnId: payment.id,
        utr: null, // acquirer_data.rrn is not documented as a UTR
      });
      expect(Math.abs(order.paidAt!.getTime() - paidAt.getTime())).toBeLessThan(1500);

      const sent = mock.paymentsRequests()[0];
      expect(sent.url).toBe(`https://api.razorpay.com/v1/orders/${await razorpayOrderId(a.orderNo)}/payments`);
      const stored = JSON.stringify(order.providerResponse);
      for (const secret of [RZP_CREDS.key_secret, 'LEAKCHECK-customer', '+919999999999', '267567962619']) {
        expect(stored).not.toContain(secret);
      }
    });

    const rejected: [string, RzpPayOptions][] = [
      ['an amount one paisa higher', { amount: 49901 }],
      ['an amount one paisa lower', { amount: 49899 }],
      ['another currency', { currency: 'USD' }],
      ['only an authorized (not captured) payment', { status: 'authorized' }],
      ['a failed payment', { status: 'failed' }],
      ['a captured status but captured=false', { captured: false }],
      ['a refunded payment', { status: 'refunded' }],
      ['no created_at', { createdAt: null }],
      ['a created_at in the future', { createdAt: new Date(Date.now() + 3_600_000) }],
      ['a created_at from before the order existed', { createdAt: new Date(Date.now() - 86_400_000) }],
      ['a payment that belongs to another Razorpay order', { onOrder: 'order_SOMEONEELSE' }],
    ];
    it.each(rejected)('does not pay with %s', async (_name, options) => {
      const a = await startedOrder();
      mock.pay(a.orderNo, options);
      expect((await view(a.orderNo).expect(200)).body.status).toBe('pending');
      expect((await orderOf(a.orderNo)).providerTxnId).toBeNull();
    });

    it('pays with the captured payment even when failed attempts came first', async () => {
      const a = await startedOrder();
      mock.pay(a.orderNo, { status: 'failed' });
      mock.pay(a.orderNo, { status: 'authorized' });
      const good = mock.pay(a.orderNo);
      expect((await view(a.orderNo).expect(200)).body.status).toBe('paid');
      expect((await orderOf(a.orderNo)).providerTxnId).toBe(good.id);
    });

    it('uses the oldest captured payment when there are two, whatever order Razorpay lists them in', async () => {
      const a = await startedOrder();
      mock.pay(a.orderNo, { createdAt: new Date(Date.now() - 10_000) }); // the newer one is listed first
      const older = mock.pay(a.orderNo, { createdAt: new Date(Date.now() - 60_000) });
      expect((await view(a.orderNo).expect(200)).body.status).toBe('paid');
      expect((await orderOf(a.orderNo)).providerTxnId).toBe(older.id);
    });

    it('pays once and flags a second captured payment as a duplicate for the merchant to refund', async () => {
      const a = await startedOrder();
      const first = mock.pay(a.orderNo, { createdAt: new Date(Date.now() - 60_000) });
      const second = mock.pay(a.orderNo, { createdAt: new Date(Date.now() - 10_000) });
      expect((await view(a.orderNo).expect(200)).body.status).toBe('paid');
      expect((await orderOf(a.orderNo)).providerTxnId).toBe(first.id);
      const audit = await prisma.auditLog.findMany({ where: { action: 'order.duplicate_payment' } });
      expect(audit).toHaveLength(1);
      expect(audit[0].metadata).toMatchObject({ providerTxnId: second.id });
    });

    it('stays pending while there are no payments', async () => {
      const a = await startedOrder();
      expect((await view(a.orderNo).expect(200)).body.status).toBe('pending');
    });

    it('stays pending when the order has no saved Razorpay order id', async () => {
      const a = await startedOrder();
      mock.pay(a.orderNo);
      await prisma.order.update({
        where: { orderNo: a.orderNo },
        data: {
          providerCheckout: { browser: { type: 'redirect', url: 'https://x.test' }, internal: {}, validUntil: null },
        },
      });
      expect((await view(a.orderNo).expect(200)).body.status).toBe('pending');
      expect(mock.paymentsRequests()).toHaveLength(0);
    });

    it.each(['timeout', 'network', 'http500', 'badjson'] as const)(
      'stays pending without crashing or logging secrets when Razorpay fails (%s)',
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

  describe('browser callback (hosted checkout success): POST /v1/callbacks/razorpay/:token', () => {
    it('checks the signature, confirms with the payments API, pays once and sends the browser back', async () => {
      const a = await startedOrder();
      const payment = mock.pay(a.orderNo);
      const form = checkoutCallbackForm(await razorpayOrderId(a.orderNo), payment.id);
      await browserCallback(a.token, form).expect(303).expect('Location', returnUrl(a.orderNo));
      expect(mock.paymentsRequests()).toHaveLength(1);
      expect((await orderOf(a.orderNo)).status).toBe('PAID');
    });

    it('verifies the signature formula from the official docs (order_id|payment_id, HMAC-SHA256 hex)', () => {
      // Sample from the Hosted Checkout "Verify Payment Signature" page.
      const provider = app.get(RazorpayProvider);
      const account = {
        id: 'a',
        testMode: true,
        callbackUrl: 'https://x.test',
        credentials: { ...RZP_CREDS, key_secret: 'EnLs21M47BllR3X8PSFtjtbd' },
      };
      const form = new URLSearchParams({
        razorpay_order_id: 'order_IEIaMR65cu6nz3',
        razorpay_payment_id: 'pay_IH4NVgf4Dreq1l',
        razorpay_signature: '0d4e745a1838664ad6c9c9902212a32d627d68e917290b0ad5f08ff4561bc50f',
      });
      const result = provider.verifyCallback(Buffer.from(form.toString()), {}, account);
      expect(result).toMatchObject({
        authentic: true,
        internalRef: { key: 'razorpay_order_id', value: 'order_IEIaMR65cu6nz3' },
      });
    });

    it('does nothing new on a replay', async () => {
      const a = await startedOrder();
      const payment = mock.pay(a.orderNo);
      const form = checkoutCallbackForm(await razorpayOrderId(a.orderNo), payment.id);
      await browserCallback(a.token, form).expect(303);
      const first = await orderOf(a.orderNo);
      await browserCallback(a.token, form).expect(303);
      expect(mock.paymentsRequests()).toHaveLength(1); // a paid order is not asked about again
      expect(await orderOf(a.orderNo)).toMatchObject({
        status: 'PAID',
        paidAt: first.paidAt,
        updatedAt: first.updatedAt,
      });
    });

    it('pays once when identical callbacks arrive in parallel', async () => {
      const a = await startedOrder();
      const payment = mock.pay(a.orderNo);
      const form = checkoutCallbackForm(await razorpayOrderId(a.orderNo), payment.id);
      const spy = jest.spyOn(evidence, 'apply');
      const responses = await Promise.all(Array.from({ length: 6 }, () => browserCallback(a.token, form)));
      expect(responses.every((r) => r.status === 303)).toBe(true);
      const outcomes = await Promise.all(spy.mock.results.map((r) => r.value as Promise<{ outcome: string }>));
      spy.mockRestore();
      expect(outcomes.filter((o) => o.outcome === 'paid')).toHaveLength(1);
    });

    it('never trusts the callback itself: a valid signature but no captured payment at Razorpay stays pending', async () => {
      const a = await startedOrder();
      const forged = checkoutCallbackForm(await razorpayOrderId(a.orderNo), 'pay_NEVERHAPPENED');
      await browserCallback(a.token, forged).expect(303);
      expect((await orderOf(a.orderNo)).status).toBe('PENDING');
    });

    it('rejects a bad, missing or foreign signature with 401 and no side effects', async () => {
      const a = await startedOrder();
      mock.pay(a.orderNo);
      const rzpId = await razorpayOrderId(a.orderNo);
      const good = checkoutCallbackForm(rzpId, 'pay_mock2');

      await browserCallback(a.token, { ...good, razorpay_payment_id: 'pay_other' }).expect(401); // changed after signing
      await browserCallback(a.token, { ...good, razorpay_order_id: 'order_other' }).expect(401);
      await browserCallback(a.token, { ...good, razorpay_signature: 'garbage' }).expect(401);
      await browserCallback(a.token, { ...good, razorpay_signature: '' }).expect(401);
      const { razorpay_signature: _dropped, ...unsigned } = good;
      await browserCallback(a.token, unsigned).expect(401);
      await browserCallback(a.token, checkoutCallbackForm(rzpId, 'pay_mock2', {}, 'some-other-secret')).expect(401);
      // Signed with the WEBHOOK secret: that secret is not for browser callbacks.
      await browserCallback(a.token, checkoutCallbackForm(rzpId, 'pay_mock2', {}, RZP_CREDS.webhook_secret)).expect(
        401,
      );
      expect(mock.paymentsRequests()).toHaveLength(0);
      expect((await orderOf(a.orderNo)).status).toBe('PENDING');
    });

    it('answers unknown tokens and wrong providers with the same 401', async () => {
      const a = await startedOrder();
      const form = checkoutCallbackForm(await razorpayOrderId(a.orderNo), 'pay_x');
      const unknown = await browserCallback('x'.repeat(32), form).expect(401);
      const wrongProvider = await browserCallback(a.token, form, 'cashfree').expect(401);
      expect(withoutRequestId(wrongProvider.body)).toEqual(withoutRequestId(unknown.body));
    });

    it("cannot pay another merchant's order, and answers the same for unknown Razorpay orders", async () => {
      const mine = await startedOrder();
      const theirs = await merchant();
      const payment = mock.pay(mine.orderNo);
      // Authentic for THEIR account (the tests share one fake secret), but naming MY Razorpay order.
      const form = checkoutCallbackForm(await razorpayOrderId(mine.orderNo), payment.id);
      const crossed = await browserCallback(theirs.token, form).expect(200);
      const unknown = await browserCallback(theirs.token, checkoutCallbackForm('order_UNKNOWN', 'pay_x')).expect(200);
      expect(withoutRequestId(crossed.body)).toEqual(withoutRequestId(unknown.body));
      expect(mock.paymentsRequests()).toHaveLength(0);
      expect((await orderOf(mine.orderNo)).status).toBe('PENDING');
    });
  });

  describe('webhook: POST /v1/callbacks/razorpay/:token', () => {
    it.each(['payment.captured', 'order.paid'])(
      'pays once on a signed %s event (confirmed with the API)',
      async (event) => {
        const a = await startedOrder();
        const payment = mock.pay(a.orderNo);
        const hook = webhook(event, await razorpayOrderId(a.orderNo), payment.id);
        const res = await sendWebhook(a.token, hook).expect(200);
        expect(res.body).toEqual({ received: true });
        expect(mock.paymentsRequests()).toHaveLength(1);
        expect((await orderOf(a.orderNo)).status).toBe('PAID');
        await sendWebhook(a.token, hook).expect(200); // Razorpay may deliver the same event twice
        expect(mock.paymentsRequests()).toHaveLength(1);
      },
    );

    it('pays once when the same webhook arrives in parallel', async () => {
      const a = await startedOrder();
      const payment = mock.pay(a.orderNo);
      const hook = webhook('payment.captured', await razorpayOrderId(a.orderNo), payment.id);
      const spy = jest.spyOn(evidence, 'apply');
      await Promise.all(Array.from({ length: 6 }, () => sendWebhook(a.token, hook).expect(200)));
      const outcomes = await Promise.all(spy.mock.results.map((r) => r.value as Promise<{ outcome: string }>));
      spy.mockRestore();
      expect(outcomes.filter((o) => o.outcome === 'paid')).toHaveLength(1);
    });

    it('never trusts the event body: a signed "captured" event with no captured payment stays pending', async () => {
      const a = await startedOrder();
      await sendWebhook(a.token, webhook('payment.captured', await razorpayOrderId(a.orderNo), 'pay_NEVER')).expect(
        200,
      );
      expect((await orderOf(a.orderNo)).status).toBe('PENDING');
    });

    it('rejects a bad, tampered or wrongly keyed signature with 401 and no side effects', async () => {
      const a = await startedOrder();
      const payment = mock.pay(a.orderNo);
      const rzpId = await razorpayOrderId(a.orderNo);
      const good = webhook('payment.captured', rzpId, payment.id);

      await sendWebhook(a.token, good, 'garbage').expect(401);
      await sendWebhook(a.token, good, '').expect(401);
      await sendWebhook(a.token, { ...good, body: good.body.replace('captured', 'xaptured') }).expect(401); // changed after signing
      await sendWebhook(a.token, webhook('payment.captured', rzpId, payment.id, 'some-other-secret')).expect(401);
      // Signed with the KEY secret: that secret is not for webhooks.
      await sendWebhook(a.token, webhook('payment.captured', rzpId, payment.id, RZP_CREDS.key_secret)).expect(401);
      // A header that is present but the body re-serialised: the signature covers the raw bytes.
      await sendWebhook(a.token, { ...good, body: JSON.stringify(JSON.parse(good.body), null, 2) }).expect(401);
      expect(mock.paymentsRequests()).toHaveLength(0);
      expect((await orderOf(a.orderNo)).status).toBe('PENDING');
    });

    it('acknowledges other signed events without asking Razorpay anything', async () => {
      const a = await startedOrder();
      for (const event of ['payment.failed', 'payment.authorized', 'refund.processed']) {
        await sendWebhook(a.token, webhook(event, await razorpayOrderId(a.orderNo), 'pay_x')).expect(200);
      }
      await sendWebhook(a.token, webhook('payment.captured', null, 'pay_x')).expect(200); // no order id in the event
      // Correctly signed valid JSON that is not an event object: acknowledged, nothing to act on.
      // (Invalid JSON never gets this far: the body parser answers 400 first.)
      const raw = '[1,2]';
      const signature = createHmac('sha256', RZP_CREDS.webhook_secret).update(raw).digest('hex');
      await sendWebhook(a.token, { body: raw, signature }).expect(200);
      expect(mock.paymentsRequests()).toHaveLength(0);
    });

    it("cannot pay another merchant's order", async () => {
      const mine = await startedOrder();
      const theirs = await merchant();
      const payment = mock.pay(mine.orderNo);
      const hook = webhook('payment.captured', await razorpayOrderId(mine.orderNo), payment.id);
      await sendWebhook(theirs.token, hook).expect(200); // authentic for their account, but not their order
      expect(mock.paymentsRequests()).toHaveLength(0);
      expect((await orderOf(mine.orderNo)).status).toBe('PENDING');
    });

    it('records a late payment for an expired order and flags a cancelled one', async () => {
      const late = await startedOrder();
      await prisma.order.update({
        where: { orderNo: late.orderNo },
        data: { status: 'EXPIRED', expiresAt: new Date(Date.now() - 60_000) },
      });
      const latePayment = mock.pay(late.orderNo);
      await sendWebhook(
        late.token,
        webhook('payment.captured', await razorpayOrderId(late.orderNo), latePayment.id),
      ).expect(200);
      expect((await orderOf(late.orderNo)).status).toBe('PAID');
      expect(await prisma.auditLog.count({ where: { action: 'order.late_payment' } })).toBe(1);

      const cancelled = await startedOrder();
      await prisma.order.update({ where: { orderNo: cancelled.orderNo }, data: { status: 'CANCELLED' } });
      const payment = mock.pay(cancelled.orderNo);
      await sendWebhook(
        cancelled.token,
        webhook('payment.captured', await razorpayOrderId(cancelled.orderNo), payment.id),
      ).expect(200);
      expect((await orderOf(cancelled.orderNo)).status).toBe('CANCELLED');
      expect(await prisma.auditLog.count({ where: { action: 'order.paid_after_cancel' } })).toBe(1);
    });

    it('does not pay an order that expired more than 24 hours ago, and leaves an audit row for follow-up', async () => {
      const a = await startedOrder();
      await prisma.order.update({
        where: { orderNo: a.orderNo },
        data: { status: 'EXPIRED', expiresAt: new Date(Date.now() - 25 * 3_600_000) },
      });
      const payment = mock.pay(a.orderNo, { createdAt: new Date() });
      await sendWebhook(a.token, webhook('payment.captured', await razorpayOrderId(a.orderNo), payment.id)).expect(200);
      expect((await orderOf(a.orderNo)).status).toBe('EXPIRED');
      expect(await prisma.auditLog.count({ where: { action: 'order.paid_after_expiry_window' } })).toBe(1);
    });

    it('still sends the browser back when the order lookup fails after a verified callback', async () => {
      const a = await startedOrder();
      const payment = mock.pay(a.orderNo);
      const form = checkoutCallbackForm(await razorpayOrderId(a.orderNo), payment.id);
      const spy = jest.spyOn(prisma.order, 'findFirst').mockRejectedValueOnce(new Error('db down'));
      const output = captureOutput();
      try {
        await browserCallback(a.token, form).expect(200); // not a 401: the callback itself was authentic
      } finally {
        output.restore();
        spy.mockRestore();
      }
      expect((await orderOf(a.orderNo)).status).toBe('PENDING'); // the status check picks it up later
      expect((await view(a.orderNo).expect(200)).body.status).toBe('paid');
    });

    it('rejects callbacks when the needed secret is missing from the saved credentials', () => {
      const provider = app.get(RazorpayProvider);
      const base = { id: 'a', testMode: true, callbackUrl: 'https://x.test' };
      const form = Buffer.from(new URLSearchParams(checkoutCallbackForm('order_x', 'pay_x')).toString());
      const hook = webhook('payment.captured', 'order_x', 'pay_x');
      const noKeySecret = { ...base, credentials: { key_id: 'k', webhook_secret: RZP_CREDS.webhook_secret } };
      const noWebhookSecret = { ...base, credentials: { key_id: 'k', key_secret: RZP_CREDS.key_secret } };
      expect(provider.verifyCallback(form, {}, noKeySecret).authentic).toBe(false);
      expect(
        provider.verifyCallback(Buffer.from(hook.body), { 'x-razorpay-signature': hook.signature }, noWebhookSecret)
          .authentic,
      ).toBe(false);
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
      const payment = mock.pay(a.orderNo);
      await view(a.orderNo).expect(200); // records the Razorpay payment id on the order
      return { ...a, payment };
    }

    it('sends the documented refund request (receipt = our refund id) and maps the status answers', async () => {
      const a = await paidOrder();
      const { provider, providerOrder, account } = await ctx(a.orderNo);
      const refund = refundRequest(10_050n);

      const created = await provider.refund(providerOrder, refund, account);
      expect(created).toMatchObject({ status: 'pending', providerRefundId: expect.stringMatching(/^rfnd_/) as string });
      const sent = mock.requests.find((r) => r.method === 'POST' && r.url.endsWith('/refund'))!;
      expect(sent.url).toBe(`https://api.razorpay.com/v1/payments/${a.payment.id}/refund`);
      expect(JSON.parse(sent.body!)).toEqual({
        amount: 10050,
        speed: 'normal',
        receipt: refund.id,
        notes: { order_no: a.orderNo },
      });

      expect((await provider.checkRefund(providerOrder, refund, account)).status).toBe('pending');
      mock.settleRefund(refund.id, 'processed');
      expect((await provider.checkRefund(providerOrder, refund, account)).status).toBe('processed');
      mock.settleRefund(refund.id, 'failed');
      expect((await provider.checkRefund(providerOrder, refund, account)).status).toBe('failed');
    });

    it('finds the existing refund when a retry hits the duplicate-receipt error (no second refund)', async () => {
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
      mock.failNext = { on: '/refund', mode: 'http500' };
      await expect(provider.refund(providerOrder, refundRequest(10_000n), account)).rejects.toThrow();
      expect(mock.refunds).toHaveLength(0);
    });

    it('refuses to refund an order that has no Razorpay payment id', async () => {
      const a = await startedOrder();
      const { provider, providerOrder, account } = await ctx(a.orderNo);
      await expect(provider.refund(providerOrder, refundRequest(100n), account)).rejects.toThrow();
      expect(mock.requests.filter((r) => r.url.endsWith('/refund'))).toHaveLength(0);
    });
  });

  it('never writes Razorpay credentials to the logs', async () => {
    const output = captureOutput();
    try {
      const a = await startedOrder();
      const payment = mock.pay(a.orderNo);
      const rzpId = await razorpayOrderId(a.orderNo);
      await browserCallback(a.token, checkoutCallbackForm(rzpId, payment.id)).expect(303);
      await browserCallback(a.token, { ...checkoutCallbackForm(rzpId, payment.id), razorpay_signature: 'bad' }).expect(
        401,
      );
      await sendWebhook(a.token, webhook('payment.captured', rzpId, payment.id), 'bad').expect(401);
      mock.failNext = { on: '/v1/orders', mode: 'http500' };
      await start(await newOrder(await merchant())).expect(502);
    } finally {
      output.restore();
    }
    expect(output.text()).not.toContain(LEAK_MARKER);
  });
});
