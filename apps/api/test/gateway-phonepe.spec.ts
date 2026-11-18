import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PaymentEvidenceService } from '../src/providers/payment-evidence.service';
import { ProviderRegistry } from '../src/providers/payment-provider';
import { ProviderGatewayService } from '../src/providers/provider-gateway.service';
import { ProviderHttpClient } from '../src/providers/provider-http.client';
import type { PrismaService } from '../src/prisma/prisma.service';
import { PHONEPE_CREDS, PhonePeMock, phonepeWebhookAuth, phonepeWebhookBody } from './phonepe-mock';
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

describe('PhonePe PG (Standard Checkout v2)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let evidence: PaymentEvidenceService;
  const mock = new PhonePeMock();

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
    mock.tokenCalls = 0;
    mock.tokenExpiresInSec = 3600;
    mock.tokenDelayMs = 0;
    mock.statusDelayMs = 0;
    mock.failNext = null;
    mock.revokeTokens();
    clearTokenCache();
  });

  /** The provider caches tokens per credentials; tests start from an empty cache. */
  const clearTokenCache = () =>
    (app.get(ProviderRegistry).get('PHONEPE_PG') as unknown as { tokens: Map<string, unknown> }).tokens.clear();
  const server = () => app.getHttpServer();
  const view = (orderNo: string) => request(server()).get(`/v1/checkout/${orderNo}`);
  const start = (orderNo: string) => request(server()).post(`/v1/checkout/${orderNo}/start`);
  const orderOf = (orderNo: string) => prisma.order.findUniqueOrThrow({ where: { orderNo } });
  const audits = (action: string) => prisma.auditLog.findMany({ where: { action } });
  /** Lets the status check run again right away (it is rate limited to once per 5 s). */
  const allowRecheck = (orderNo: string) =>
    prisma.order.update({ where: { orderNo }, data: { lastCheckedAt: new Date(Date.now() - 60_000) } });

  async function merchant(testMode = true) {
    const owner = await signup(app);
    await approve(prisma, owner.merchantId);
    const key = await createKey(app, owner.token, 'live');
    const account = await createGatewayAccount(app, owner.token, 'phonepe_pg', { test_mode: testMode });
    return { owner, key, account, token: account.callback_url.split('/').pop() as string };
  }

  async function newOrder(m: Awaited<ReturnType<typeof merchant>>, amount = '499') {
    const res = await asKey(request(server()).post('/v1/orders'), m.key)
      .send({ amount, client_order_id: `c-${Math.random().toString(36).slice(2)}` })
      .expect(201);
    return res.body.order_no as string;
  }

  /** Merchant + order whose hosted checkout has been started (so PhonePe knows the order). */
  async function startedOrder(testMode = true) {
    const m = await merchant(testMode);
    const orderNo = await newOrder(m);
    await start(orderNo).expect(200);
    return { ...m, orderNo };
  }

  const callback = (token: string, body: unknown, authorization?: string, provider = 'phonepe_pg') => {
    const req = request(server()).post(`/v1/callbacks/${provider}/${token}`).set('Content-Type', 'application/json');
    if (authorization !== undefined) req.set('Authorization', authorization);
    return req.send(JSON.stringify(body));
  };

  describe('authorization token', () => {
    it('requests a token with the documented form fields and reuses it', async () => {
      const a = await startedOrder();
      const second = await newOrder(a);
      await start(second).expect(200);

      expect(mock.tokenCalls).toBe(1);
      const tokenRequest = mock.requests.find((r) => r.url.endsWith('/v1/oauth/token'))!;
      expect(tokenRequest.url).toBe('https://api-preprod.phonepe.com/apis/pg-sandbox/v1/oauth/token');
      expect(Object.fromEntries(new URLSearchParams(tokenRequest.body))).toEqual({
        client_id: PHONEPE_CREDS.client_id,
        client_version: PHONEPE_CREDS.client_version,
        client_secret: PHONEPE_CREDS.client_secret,
        grant_type: 'client_credentials',
      });
      expect(mock.payRequests.every((r) => r.headers?.Authorization === 'O-Bearer tok_1')).toBe(true);
    });

    it('fetches a new token when the cached one is about to expire', async () => {
      mock.tokenExpiresInSec = 30; // inside the 60 s safety margin
      const a = await startedOrder();
      await view(a.orderNo).expect(200);
      expect(mock.tokenCalls).toBe(2);
    });

    it('shares one token request between parallel calls', async () => {
      const m = await merchant();
      const [one, two, three] = await Promise.all([newOrder(m), newOrder(m), newOrder(m)]);
      mock.tokenDelayMs = 80;
      await Promise.all([start(one).expect(200), start(two).expect(200), start(three).expect(200)]);
      expect(mock.tokenCalls).toBe(1);
    });

    it('asks for a new token once if PhonePe answers 401', async () => {
      const a = await startedOrder();
      mock.revokeTokens();
      await allowRecheck(a.orderNo);
      await view(a.orderNo).expect(200);
      expect(mock.tokenCalls).toBe(2);
      expect(mock.statusRequests()).toHaveLength(2); // the 401 attempt, then the retry
    });

    it('answers 502 when the token request fails', async () => {
      const m = await merchant();
      const orderNo = await newOrder(m);
      mock.failNext = { on: 'oauth/token', mode: 'http500' };
      await start(orderNo).expect(502);
    });
  });

  describe('create payment', () => {
    it('sends the documented request to the sandbox and returns the hosted checkout', async () => {
      const m = await merchant(true);
      const orderNo = await newOrder(m);
      const res = await start(orderNo).expect(200);

      const pay = mock.payRequests[0];
      expect(pay.url).toBe('https://api-preprod.phonepe.com/apis/pg-sandbox/checkout/v2/pay');
      expect(JSON.parse(pay.body!)).toEqual({
        merchantOrderId: orderNo,
        amount: 49900,
        expireAfter: expect.any(Number),
        paymentFlow: {
          type: 'PG_CHECKOUT',
          merchantUrls: { redirectUrl: `https://pay.test/pay/${orderNo}?returned=1` },
        },
      });
      expect(res.body.checkout.type).toBe('redirect');
      expect(res.body.checkout.url).toMatch(/^https:\/\/mercury-uat\.phonepe\.com\/transact\/uat_v2\?token=/);
      expect(JSON.stringify(res.body)).not.toContain('OMO');
    });

    it('uses the production endpoints when test mode is off', async () => {
      const m = await merchant(false);
      await start(await newOrder(m)).expect(200);
      expect(mock.requests.map((r) => r.url)).toEqual([
        'https://api.phonepe.com/apis/identity-manager/v1/oauth/token',
        'https://api.phonepe.com/apis/pg/checkout/v2/pay',
      ]);
    });

    it('keeps the PhonePe order id server-side', async () => {
      const a = await startedOrder();
      const stored = (await orderOf(a.orderNo)).providerCheckout as { internal: Record<string, string> };
      expect(stored.internal.phonepeOrderId).toMatch(/^OMO/);
    });

    it('creates one PhonePe order when many customers open the page together', async () => {
      const m = await merchant();
      const orderNo = await newOrder(m);
      const responses = await Promise.all(Array.from({ length: 6 }, () => start(orderNo)));
      expect(responses.every((r) => r.status === 200)).toBe(true);
      expect(mock.payRequests).toHaveLength(1);
    });

    it('refuses a redirect URL that is not an https phonepe.com page', async () => {
      const m = await merchant();
      const orderNo = await newOrder(m);
      const original = mock.handle.bind(mock);
      const spy = jest.spyOn(app.get(ProviderHttpClient), 'send').mockImplementation(async (req) => {
        const res = await original(req);
        if (req.url.endsWith('/checkout/v2/pay')) {
          return { ...res, body: { ...(res.body as object), redirectUrl: 'https://evil.example/phonepe.com' } };
        }
        return res;
      });
      try {
        await start(orderNo).expect(502);
      } finally {
        spy.mockImplementation((req) => mock.handle(req));
      }
      expect((await orderOf(orderNo)).providerCheckout).toBeNull();
    });

    it.each(['timeout', 'network', 'http500', 'badjson'] as const)(
      'answers 502 and leaves the order usable when PhonePe fails (%s)',
      async (mode) => {
        const m = await merchant();
        const orderNo = await newOrder(m);
        mock.failNext = { on: 'checkout/v2/pay', mode };
        const output = captureOutput();
        let res;
        try {
          res = await start(orderNo).expect(502);
        } finally {
          output.restore();
        }
        expect(JSON.stringify(res.body)).not.toContain(LEAK_MARKER);
        expect(output.text()).not.toContain(LEAK_MARKER);
        expect((await orderOf(orderNo)).status).toBe('PENDING');
        await start(orderNo).expect(200);
      },
    );
  });

  describe('status polling', () => {
    it('marks the order paid from the order status API alone', async () => {
      const a = await startedOrder();
      const paidAt = Date.now() - 20_000;
      mock.complete(a.orderNo, { timestamp: paidAt });

      const res = await view(a.orderNo).expect(200);
      expect(res.body.status).toBe('paid');
      const order = await orderOf(a.orderNo);
      expect(order).toMatchObject({
        status: 'PAID',
        verifiedBy: 'PROVIDER',
        providerTxnId: `OM_TXN_${a.orderNo}`,
        utr: '412345678901',
      });
      expect(order.paidAt!.getTime()).toBe(paidAt);

      const statusCall = mock.statusRequests()[0];
      expect(statusCall.url).toBe(
        `https://api-preprod.phonepe.com/apis/pg-sandbox/checkout/v2/order/${a.orderNo}/status?details=true`,
      );
      expect(JSON.stringify(order.providerResponse)).not.toContain(LEAK_MARKER);
    });

    it('stays pending until the customer pays', async () => {
      const a = await startedOrder();
      expect((await view(a.orderNo).expect(200)).body.status).toBe('pending');
    });

    const rejected: [string, Parameters<PhonePeMock['complete']>[1]][] = [
      ['amount one paisa higher', { amount: 49901 }],
      ['amount one paisa lower', { amount: 49899 }],
      ['order total and payment attempt disagree', { detailAmount: 49800 }],
      ['non-INR currency', { currency: 'USD' }],
      ['no timestamp', { timestamp: null }],
      ['a timestamp in the future', { timestamp: Date.now() + 3_600_000 }],
      ['a timestamp from before the order existed', { timestamp: Date.now() - 86_400_000 }],
      ['a different merchant order id in the answer', { echoedMerchantOrderId: 'ORDSOMEONEELSE' }],
      ['a failed payment', { state: 'FAILED' }],
    ];
    it.each(rejected)('does not pay with %s', async (_name, options) => {
      const a = await startedOrder();
      mock.complete(a.orderNo, options);
      const res = await view(a.orderNo).expect(200);
      expect(res.body.status).toBe('pending');
      expect((await orderOf(a.orderNo)).providerTxnId).toBeNull();
    });

    it.each(['timeout', 'network', 'http500', 'badjson'] as const)(
      'stays pending without crashing or logging secrets when PhonePe fails (%s)',
      async (mode) => {
        const a = await startedOrder();
        mock.complete(a.orderNo);
        mock.failNext = { on: '/status', mode };
        const output = captureOutput();
        try {
          const res = await view(a.orderNo).expect(200);
          expect(res.body.status).toBe('pending');
        } finally {
          output.restore();
        }
        expect(output.text()).not.toContain(LEAK_MARKER);
        // ...and the next check, once PhonePe is back, pays it.
        await allowRecheck(a.orderNo);
        expect((await view(a.orderNo).expect(200)).body.status).toBe('paid');
      },
    );

    it('treats PhonePe not knowing the order (404) as pending', async () => {
      const m = await merchant();
      const orderNo = await newOrder(m);
      await start(orderNo).expect(200);
      mock.orders.delete(orderNo);
      expect((await view(orderNo).expect(200)).body.status).toBe('pending');
    });
  });

  describe('webhook: POST /v1/callbacks/phonepe_pg/:token', () => {
    it('confirms with the status API, then pays the order exactly once', async () => {
      const a = await startedOrder();
      mock.complete(a.orderNo);
      const res = await callback(a.token, phonepeWebhookBody(a.orderNo), phonepeWebhookAuth()).expect(200);
      expect(res.body).toEqual({ received: true });
      expect(mock.statusRequests()).toHaveLength(1);
      expect((await orderOf(a.orderNo)).status).toBe('PAID');
    });

    it('does nothing new when the same webhook is replayed', async () => {
      const a = await startedOrder();
      mock.complete(a.orderNo);
      await callback(a.token, phonepeWebhookBody(a.orderNo), phonepeWebhookAuth()).expect(200);
      const first = await orderOf(a.orderNo);

      await callback(a.token, phonepeWebhookBody(a.orderNo), phonepeWebhookAuth()).expect(200);
      expect(mock.statusRequests()).toHaveLength(1); // a paid order is not asked about again
      expect(await orderOf(a.orderNo)).toMatchObject({
        status: 'PAID',
        paidAt: first.paidAt,
        updatedAt: first.updatedAt,
      });
      expect(await audits('order.duplicate_payment')).toHaveLength(0);
    });

    it('pays once when identical webhooks arrive in parallel', async () => {
      const a = await startedOrder();
      mock.complete(a.orderNo);
      const spy = jest.spyOn(evidence, 'apply');
      const responses = await Promise.all(
        Array.from({ length: 8 }, () => callback(a.token, phonepeWebhookBody(a.orderNo), phonepeWebhookAuth())),
      );
      expect(responses.every((r) => r.status === 200)).toBe(true);
      const outcomes = await Promise.all(spy.mock.results.map((r) => r.value as Promise<{ outcome: string }>));
      spy.mockRestore();
      expect(outcomes.filter((o) => o.outcome === 'paid')).toHaveLength(1);
      expect((await orderOf(a.orderNo)).status).toBe('PAID');
      expect(await audits('order.duplicate_payment')).toHaveLength(0);
    });

    it('never trusts the webhook body: it says COMPLETED but PhonePe says pending', async () => {
      const a = await startedOrder();
      await callback(a.token, phonepeWebhookBody(a.orderNo, 'COMPLETED'), phonepeWebhookAuth()).expect(200);
      expect((await orderOf(a.orderNo)).status).toBe('PENDING');
    });

    it('rejects a wrong, missing or malformed Authorization header with 401 and no side effects', async () => {
      const a = await startedOrder();
      mock.complete(a.orderNo);
      const body = phonepeWebhookBody(a.orderNo);
      await callback(a.token, body, phonepeWebhookAuth('someone', 'else')).expect(401);
      await callback(a.token, body, phonepeWebhookAuth(PHONEPE_CREDS.webhook_username, 'wrong')).expect(401);
      await callback(a.token, body, 'not-hex').expect(401);
      await callback(a.token, body, '').expect(401);
      await callback(a.token, body).expect(401);
      expect(mock.statusRequests()).toHaveLength(0);
      expect((await orderOf(a.orderNo)).status).toBe('PENDING');
    });

    it('answers unknown tokens, wrong provider paths and bad auth identically', async () => {
      const a = await startedOrder();
      const body = phonepeWebhookBody(a.orderNo);
      const badAuth = await callback(a.token, body, 'bad').expect(401);
      const unknownToken = await callback('x'.repeat(32), body, phonepeWebhookAuth()).expect(401);
      const wrongProvider = await callback(a.token, body, phonepeWebhookAuth(), 'razorpay').expect(401);
      const notAProvider = await callback(a.token, body, phonepeWebhookAuth(), 'stripe').expect(401);
      for (const res of [unknownToken, wrongProvider, notAProvider])
        expect(withoutRequestId(res.body)).toEqual(withoutRequestId(badAuth.body));
    });

    it('gives the same answer for a real and an unknown order number', async () => {
      const a = await startedOrder();
      const real = await callback(a.token, phonepeWebhookBody(a.orderNo), phonepeWebhookAuth()).expect(200);
      const unknown = await callback(a.token, phonepeWebhookBody('ORDAAAAAAAAAAAAAAAA2'), phonepeWebhookAuth()).expect(
        200,
      );
      expect(unknown.body).toEqual(real.body);
    });

    it("cannot be used to pay another merchant's order", async () => {
      const mine = await startedOrder();
      const theirs = await merchant();
      mock.complete(mine.orderNo);
      // The other merchant's own (valid) credentials and token, but my order number.
      await callback(theirs.token, phonepeWebhookBody(mine.orderNo), phonepeWebhookAuth()).expect(200);
      expect(mock.statusRequests()).toHaveLength(0);
      expect((await orderOf(mine.orderNo)).status).toBe('PENDING');
    });

    it('ignores refund events and unreadable bodies', async () => {
      const a = await startedOrder();
      const refundEvent = {
        event: 'pg.refund.completed',
        payload: { originalMerchantOrderId: a.orderNo, state: 'COMPLETED' },
      };
      await callback(a.token, refundEvent, phonepeWebhookAuth()).expect(200);
      await request(server())
        .post(`/v1/callbacks/phonepe_pg/${a.token}`)
        .set('Content-Type', 'text/plain')
        .set('Authorization', phonepeWebhookAuth())
        .send('not json at all')
        .expect(200);
      expect(mock.statusRequests()).toHaveLength(0);
    });

    it('answers within the time budget even if PhonePe is slow, and finishes in the background', async () => {
      const a = await startedOrder();
      mock.complete(a.orderNo);
      mock.statusDelayMs = 3_000;
      const began = Date.now();
      await callback(a.token, phonepeWebhookBody(a.orderNo), phonepeWebhookAuth()).expect(200);
      expect(Date.now() - began).toBeLessThan(2_900);

      await new Promise((resolve) => setTimeout(resolve, 1_200));
      expect((await orderOf(a.orderNo)).status).toBe('PAID');
    });

    it('records a late payment for an expired order', async () => {
      const a = await startedOrder();
      await prisma.order.update({
        where: { orderNo: a.orderNo },
        data: { status: 'EXPIRED', expiresAt: new Date(Date.now() - 60_000) },
      });
      mock.complete(a.orderNo);
      await callback(a.token, phonepeWebhookBody(a.orderNo), phonepeWebhookAuth()).expect(200);
      expect((await orderOf(a.orderNo)).status).toBe('PAID');
      expect(await audits('order.late_payment')).toHaveLength(1);
    });

    it('does not pay a cancelled order and flags it for review', async () => {
      const a = await startedOrder();
      await asKey(request(server()).post(`/v1/orders/${a.orderNo}/cancel`), a.key).expect(200);
      mock.complete(a.orderNo);
      await callback(a.token, phonepeWebhookBody(a.orderNo), phonepeWebhookAuth()).expect(200);
      expect((await orderOf(a.orderNo)).status).toBe('CANCELLED');
      expect(await audits('order.paid_after_cancel')).toHaveLength(1);
    });
  });

  describe('refund API calls', () => {
    const ctx = async (orderNo: string) => {
      const order = await prisma.order.findUniqueOrThrow({ where: { orderNo }, include: { paymentAccount: true } });
      return app.get(ProviderGatewayService).context(order);
    };
    const refundRequest = (amountPaise: bigint) => ({
      id: `refund-${Math.random().toString(36).slice(2)}`,
      amountPaise,
      reason: null,
    });

    it('sends the documented refund request and reads the status', async () => {
      const a = await startedOrder();
      mock.complete(a.orderNo);
      const { provider, providerOrder, account } = await ctx(a.orderNo);
      const refund = refundRequest(10_000n);

      const created = await provider.refund(providerOrder, refund, account);
      expect(created).toMatchObject({ status: 'pending', providerRefundId: expect.stringMatching(/^OMR/) });
      const sent = mock.requests.find((r) => r.url.endsWith('/payments/v2/refund'))!;
      expect(JSON.parse(sent.body!)).toEqual({
        merchantRefundId: refund.id,
        originalMerchantOrderId: a.orderNo,
        amount: 10_000,
      });
      expect(sent.url).toBe('https://api-preprod.phonepe.com/apis/pg-sandbox/payments/v2/refund');

      expect((await provider.checkRefund(providerOrder, refund, account)).status).toBe('pending');
      mock.settleRefund(refund.id, 'COMPLETED');
      expect((await provider.checkRefund(providerOrder, refund, account)).status).toBe('processed');
      mock.settleRefund(refund.id, 'FAILED');
      expect((await provider.checkRefund(providerOrder, refund, account)).status).toBe('failed');
    });

    it('reports a refusal as failed, and an outage as an error (outcome unknown)', async () => {
      const a = await startedOrder();
      mock.complete(a.orderNo);
      const { provider, providerOrder, account } = await ctx(a.orderNo);

      // Above the order amount: PhonePe answers 400.
      expect((await provider.refund(providerOrder, refundRequest(60_000n), account)).status).toBe('failed');

      mock.failNext = { on: '/payments/v2/refund', mode: 'http500' };
      await expect(provider.refund(providerOrder, refundRequest(10_000n), account)).rejects.toThrow();
    });

    it('treats an unknown refund as pending and "not found"', async () => {
      const a = await startedOrder();
      const { provider, providerOrder, account } = await ctx(a.orderNo);
      expect(await provider.checkRefund(providerOrder, refundRequest(100n), account)).toMatchObject({
        status: 'pending',
        notFound: true,
      });
    });

    it('treats only a 404 as "no such refund": a throttle or an outage on the lookup is an error', async () => {
      const a = await startedOrder();
      const { provider, providerOrder, account } = await ctx(a.orderNo);
      const send = jest.spyOn(app.get(ProviderHttpClient), 'send'); // the spy installed in beforeAll
      const original = send.getMockImplementation()!;
      const lookupAnswers = (status: number) =>
        send.mockImplementation((req) =>
          req.url.includes('/payments/v2/refund/') && req.url.endsWith('/status')
            ? Promise.resolve({ status, body: null })
            : original(req),
        );
      try {
        lookupAnswers(404);
        expect(await provider.checkRefund(providerOrder, refundRequest(100n), account)).toMatchObject({
          notFound: true,
        });
        for (const status of [429, 500, 502, 503]) {
          lookupAnswers(status);
          await expect(provider.checkRefund(providerOrder, refundRequest(100n), account)).rejects.toThrow();
        }
      } finally {
        send.mockImplementation(original);
      }
    });
  });

  describe('review fixes', () => {
    it('pays an expired order from the status API when the webhook never arrives (inside the late window)', async () => {
      const a = await startedOrder();
      await prisma.order.update({
        where: { orderNo: a.orderNo },
        data: { status: 'EXPIRED', expiresAt: new Date(Date.now() - 60_000) },
      });
      mock.complete(a.orderNo);

      const res = await view(a.orderNo).expect(200);
      expect(res.body.status).toBe('paid');
      expect(await audits('order.late_payment')).toHaveLength(1);
    });

    it('stops asking PhonePe once the late-payment window has closed', async () => {
      const a = await startedOrder();
      await prisma.order.update({
        where: { orderNo: a.orderNo },
        data: { status: 'EXPIRED', expiresAt: new Date(Date.now() - 25 * 3_600_000) },
      });
      mock.complete(a.orderNo);
      expect((await view(a.orderNo).expect(200)).body.status).toBe('expired');
      expect(mock.statusRequests()).toHaveLength(0);
    });

    it('does not cancel an order the customer already paid for', async () => {
      const a = await startedOrder();
      mock.complete(a.orderNo); // paid at PhonePe, no webhook or poll yet
      await asKey(request(server()).post(`/v1/orders/${a.orderNo}/cancel`), a.key).expect(409);
      expect((await orderOf(a.orderNo)).status).toBe('PAID');
      expect(await audits('order.paid_after_cancel')).toHaveLength(0);
    });

    it('still cancels an unpaid order, even if PhonePe cannot be reached', async () => {
      const a = await startedOrder();
      mock.failNext = { on: '/status', mode: 'timeout' };
      await asKey(request(server()).post(`/v1/orders/${a.orderNo}/cancel`), a.key).expect(200);
      expect((await orderOf(a.orderNo)).status).toBe('CANCELLED');
    });

    /** Makes the saved session look lapsed, keeping everything else (incl. PhonePe's order id). */
    const lapseSession = async (orderNo: string) => {
      const saved = (await orderOf(orderNo)).providerCheckout as Record<string, unknown>;
      await prisma.order.update({
        where: { orderNo },
        data: { providerCheckout: { ...saved, validUntil: new Date(Date.now() - 1_000).toISOString() } },
      });
    };

    it('never opens a second PhonePe order when the session lapsed (PhonePe rejects duplicates)', async () => {
      const a = await startedOrder();
      await lapseSession(a.orderNo);
      const res = await start(a.orderNo).expect(409);
      expect(res.body.message).toMatch(/new payment link/);
      expect(mock.payRequests).toHaveLength(1);
      expect(mock.statusRequests().length).toBeGreaterThanOrEqual(1); // it asked about a payment first
    });

    it('finds a payment made on the lapsed session instead of opening another one', async () => {
      const a = await startedOrder();
      await lapseSession(a.orderNo);
      mock.complete(a.orderNo);
      const res = await start(a.orderNo).expect(409);
      expect(res.body.message).toMatch(/paid/);
      expect((await orderOf(a.orderNo)).status).toBe('PAID');
      expect(mock.payRequests).toHaveLength(1);
    });

    it('does not pay when PhonePe answers with a different PhonePe order id than the one it created', async () => {
      const a = await startedOrder();
      mock.complete(a.orderNo, { echoedOrderId: 'OMO_SOMEONE_ELSE' });
      expect((await view(a.orderNo).expect(200)).body.status).toBe('pending');
    });

    it('blocks switching test mode while payments are in progress, and shows the mode on orders', async () => {
      const a = await startedOrder(); // test_mode: true, one pending order
      const patch = (body: object) =>
        request(server())
          .patch(`/v1/merchant/payment-accounts/${a.account.id}`)
          .set('Authorization', `Bearer ${a.owner.token}`)
          .send(body);

      await patch({ test_mode: false }).expect(409);
      expect((await prisma.paymentAccount.findUniqueOrThrow({ where: { id: a.account.id } })).providerTestMode).toBe(
        true,
      );
      await patch({ test_mode: true }).expect(200); // an unchanged value is fine

      const order = await asKey(request(server()).get(`/v1/orders/${a.orderNo}`), a.key).expect(200);
      expect(order.body.provider_test_mode).toBe(true);

      await asKey(request(server()).post(`/v1/orders/${a.orderNo}/cancel`), a.key).expect(200);
      await patch({ test_mode: false }).expect(200);
    });
  });

  it('never writes PhonePe credentials to the logs across success and failure flows', async () => {
    const output = captureOutput();
    try {
      const a = await startedOrder();
      mock.complete(a.orderNo);
      await callback(a.token, phonepeWebhookBody(a.orderNo), phonepeWebhookAuth()).expect(200);
      await callback(a.token, phonepeWebhookBody(a.orderNo), 'bad').expect(401);
      clearTokenCache();
      mock.failNext = { on: 'oauth/token', mode: 'http500' };
      const m = await merchant();
      await start(await newOrder(m)).expect(502);
    } finally {
      output.restore();
    }
    expect(output.text()).not.toContain(LEAK_MARKER);
  });
});
