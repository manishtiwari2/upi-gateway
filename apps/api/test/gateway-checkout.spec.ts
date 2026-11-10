import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { ProviderRegistry } from '../src/providers/payment-provider';
import { STATUS_CHECK_MIN_INTERVAL_MS } from '../src/providers/provider-gateway.service';
import type { PrismaService } from '../src/prisma/prisma.service';
import { FakeProvider } from './fake-provider';
import {
  LEAK_MARKER,
  approve,
  asKey,
  captureOutput,
  createAccount,
  createApp,
  createGatewayAccount,
  createKey,
  resetDatabase,
  signup,
} from './helpers';

describe('Gateway checkout (start + status polling)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const fake = new FakeProvider('RAZORPAY');

  beforeAll(async () => {
    ({ app, prisma } = await createApp());
    app.get(ProviderRegistry).register(fake);
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase(prisma);
    fake.reset();
  });

  const server = () => app.getHttpServer();
  const view = (orderNo: string) => request(server()).get(`/v1/checkout/${orderNo}`);
  const start = (orderNo: string) => request(server()).post(`/v1/checkout/${orderNo}/start`);

  /** Live merchant with a gateway account and one pending ₹499 order. */
  async function gatewayOrder() {
    const owner = await signup(app);
    await approve(prisma, owner.merchantId);
    const key = await createKey(app, owner.token, 'live');
    const account = await createGatewayAccount(app, owner.token, 'razorpay');
    const res = await asKey(request(server()).post('/v1/orders'), key)
      .send({ amount: '499', client_order_id: `c-${Math.random().toString(36).slice(2)}` })
      .expect(201);
    return { owner, key, account, orderNo: res.body.order_no as string };
  }

  const paidEvidence = () => ({ status: 'paid' as const, utr: '412345678901' });
  const orderOf = (orderNo: string) => prisma.order.findUniqueOrThrow({ where: { orderNo } });
  const backdateCheck = (orderNo: string) =>
    prisma.order.update({
      where: { orderNo },
      data: { lastCheckedAt: new Date(Date.now() - STATUS_CHECK_MIN_INTERVAL_MS - 1_000) },
    });

  describe('GET /v1/checkout/:orderNo', () => {
    it('shows a gateway order as payment_method "gateway" with nothing private', async () => {
      const { orderNo } = await gatewayOrder();
      const res = await view(orderNo).expect(200);
      expect(res.body).toMatchObject({
        payment_method: 'gateway',
        provider_name: 'Razorpay',
        status: 'pending',
        amount: '499.00',
        upi_intent: null,
        payee_name: null,
        utr: { enabled: false },
      });
      expect(JSON.stringify(res.body)).not.toContain(LEAK_MARKER);
      expect(res.body).not.toHaveProperty('provider_checkout');
    });

    it('keeps manual UPI and sandbox orders on the QR flow', async () => {
      const owner = await signup(app);
      await approve(prisma, owner.merchantId);
      const live = await createKey(app, owner.token, 'live');
      const sandbox = await createKey(app, owner.token, 'sandbox');
      await createAccount(app, owner.token);

      const manual = await asKey(request(server()).post('/v1/orders'), live)
        .send({ amount: '10', client_order_id: 'm1' })
        .expect(201);
      const test = await asKey(request(server()).post('/v1/orders'), sandbox)
        .send({ amount: '10', client_order_id: 's1' })
        .expect(201);

      for (const o of [manual, test]) {
        const res = await view(o.body.order_no).expect(200);
        expect(res.body).toMatchObject({ payment_method: 'upi_qr', provider_name: null });
      }
    });
  });

  describe('POST /v1/checkout/:orderNo/start', () => {
    it('returns the hosted checkout and stores the session, without leaking internals', async () => {
      const { orderNo } = await gatewayOrder();
      const res = await start(orderNo).expect(200);

      expect(res.body).toEqual({ checkout: { type: 'redirect', url: `https://pay.fake.test/session/${orderNo}/1` } });
      expect(JSON.stringify(res.body)).not.toContain('po_1');
      expect(JSON.stringify(res.body)).not.toContain(LEAK_MARKER);

      const stored = (await orderOf(orderNo)).providerCheckout as { internal: Record<string, string> };
      expect(stored.internal).toEqual({ providerOrderId: 'po_1' });
    });

    it('reuses a valid session instead of creating another', async () => {
      const { orderNo } = await gatewayOrder();
      const first = await start(orderNo).expect(200);
      const second = await start(orderNo).expect(200);
      expect(second.body).toEqual(first.body);
      expect(fake.calls.create).toBe(1);
    });

    it('creates only one provider session when many requests arrive together', async () => {
      const { orderNo } = await gatewayOrder();
      fake.createDelayMs = 150;
      const responses = await Promise.all(Array.from({ length: 10 }, () => start(orderNo)));
      expect(responses.every((r) => r.status === 200)).toBe(true);
      expect(new Set(responses.map((r) => (r.body as { checkout: { url: string } }).checkout.url)).size).toBe(1);
      expect(fake.calls.create).toBe(1);
    });

    it('creates a fresh session once the cached one has expired', async () => {
      const { orderNo } = await gatewayOrder();
      fake.sessionValidMs = -1_000; // already invalid when stored
      await start(orderNo).expect(200);
      fake.sessionValidMs = 10 * 60_000;
      const res = await start(orderNo).expect(200);
      expect(fake.calls.create).toBe(2);
      expect(res.body.checkout.url).toBe(`https://pay.fake.test/session/${orderNo}/2`);
      await start(orderNo).expect(200);
      expect(fake.calls.create).toBe(2);
    });

    it('answers 502 with a generic message when the provider fails, and never logs its error text', async () => {
      const { orderNo } = await gatewayOrder();
      fake.createError = new Error(`gateway said key ${LEAK_MARKER}-secret is invalid`);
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
      expect((await orderOf(orderNo)).providerCheckout).toBeNull();

      fake.createError = null;
      await start(orderNo).expect(200); // the customer can retry
    });

    it('rejects manual UPI, sandbox, unknown, paid and expired orders', async () => {
      const owner = await signup(app);
      await approve(prisma, owner.merchantId);
      const live = await createKey(app, owner.token, 'live');
      const sandbox = await createKey(app, owner.token, 'sandbox');
      await createAccount(app, owner.token);
      const manual = await asKey(request(server()).post('/v1/orders'), live)
        .send({ amount: '10', client_order_id: 'm1' })
        .expect(201);
      const test = await asKey(request(server()).post('/v1/orders'), sandbox)
        .send({ amount: '10', client_order_id: 's1' })
        .expect(201);
      await start(manual.body.order_no).expect(422);
      await start(test.body.order_no).expect(422);
      await start('ORDAAAAAAAAAAAAAAAA2').expect(404);
      await start('not-an-order').expect(404);

      const { orderNo } = await gatewayOrder();
      await prisma.order.update({ where: { orderNo }, data: { status: 'PAID' } });
      await start(orderNo).expect(409);

      const second = await gatewayOrder();
      await prisma.order.update({
        where: { orderNo: second.orderNo },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      await start(second.orderNo).expect(409);
      expect(fake.calls.create).toBe(0);
    });

    it('answers 503 when no implementation is registered for the provider', async () => {
      const owner = await signup(app);
      await approve(prisma, owner.merchantId);
      const key = await createKey(app, owner.token, 'live');
      await createGatewayAccount(app, owner.token, 'cashfree');
      const res = await asKey(request(server()).post('/v1/orders'), key)
        .send({ amount: '10', client_order_id: 'cf1' })
        .expect(201);
      // Every provider is registered now, so make the registry forget this one.
      const lookup = jest.spyOn(app.get(ProviderRegistry), 'get').mockReturnValue(null);
      try {
        await start(res.body.order_no).expect(503);
      } finally {
        lookup.mockRestore();
      }
    });
  });

  describe('status polling through GET /v1/checkout/:orderNo', () => {
    it('does not call the provider before a checkout session exists', async () => {
      const { orderNo } = await gatewayOrder();
      await view(orderNo).expect(200);
      expect(fake.calls.status).toBe(0);
    });

    it('calls the provider at most once per interval, even for parallel polls', async () => {
      const { orderNo } = await gatewayOrder();
      await start(orderNo).expect(200);

      await Promise.all(Array.from({ length: 8 }, () => view(orderNo).expect(200)));
      expect(fake.calls.status).toBe(1);

      await view(orderNo).expect(200);
      expect(fake.calls.status).toBe(1); // still inside the 5 s window

      await backdateCheck(orderNo);
      await view(orderNo).expect(200);
      expect(fake.calls.status).toBe(2);
    });

    it('marks the order paid from the status API alone (no callback)', async () => {
      const { orderNo } = await gatewayOrder();
      await start(orderNo).expect(200);
      fake.statusFor = paidEvidence;

      const res = await view(orderNo).expect(200);
      expect(res.body.status).toBe('paid');
      expect(await orderOf(orderNo)).toMatchObject({
        status: 'PAID',
        verifiedBy: 'PROVIDER',
        providerTxnId: `fake_txn_${orderNo}`,
        utr: '412345678901',
      });
    });

    it('does not pay when the provider reports the wrong amount', async () => {
      const { orderNo } = await gatewayOrder();
      await start(orderNo).expect(200);
      fake.statusFor = () => ({ status: 'paid', amountPaise: 49899n });
      const res = await view(orderNo).expect(200);
      expect(res.body.status).toBe('pending');
    });

    it('stays pending and does not crash when the provider call fails', async () => {
      const { orderNo } = await gatewayOrder();
      await start(orderNo).expect(200);
      fake.statusError = new Error(`timeout ${LEAK_MARKER}`);
      const output = captureOutput();
      try {
        const res = await view(orderNo).expect(200);
        expect(res.body.status).toBe('pending');
      } finally {
        output.restore();
      }
      expect(output.text()).not.toContain(LEAK_MARKER);
    });

    it('does not poll once the order is no longer pending', async () => {
      const { orderNo } = await gatewayOrder();
      await start(orderNo).expect(200);
      await prisma.order.update({ where: { orderNo }, data: { status: 'CANCELLED' } });
      await view(orderNo).expect(200);
      expect(fake.calls.status).toBe(0);
    });
  });
});
