import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { startOfIstDay, startOfIstMonth } from '../src/common/time';
import { ProviderRegistry, type ProviderRefundResult } from '../src/providers/payment-provider';
import type { PrismaService } from '../src/prisma/prisma.service';
import { FakeProvider } from './fake-provider';
import { approve, asKey, createApp, createGatewayAccount, createKey, resetDatabase, signup } from './helpers';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const pendingRefund = (): ProviderRefundResult => ({ status: 'pending', providerRefundId: 'prf_1', raw: {} });

type Owner = Awaited<ReturnType<typeof signup>>;

/** The India calendar date (YYYY-MM-DD) of the day that starts at `istMidnight` (a UTC instant). */
const istDate = (istMidnight: number) => new Date(istMidnight + 12 * HOUR).toISOString().slice(0, 10);

describe('Dashboard endpoints: stats, order search, timeline and refunds', () => {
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
    fake.refundAnswer = pendingRefund;
  });

  const http = () => request(app.getHttpServer());
  const auth = (who: { token: string }) => ({ Authorization: `Bearer ${who.token}` });
  let counter = 0;

  /** Adds a person with a role to a merchant and points their session at it. */
  async function member(owner: Owner, role: 'DEVELOPER' | 'SUPPORT') {
    const user = await signup(app);
    await prisma.membership.create({ data: { merchantId: owner.merchantId, userId: user.userId, role } });
    await http().post('/v1/auth/switch-merchant').set(auth(user)).send({ merchant_id: owner.merchantId }).expect(200);
    return user;
  }

  /** Writes an order straight into the table, so dates and states can be exact. */
  function order(
    merchantId: string,
    data: Partial<{
      environment: 'LIVE' | 'SANDBOX';
      status: 'PENDING' | 'PAID' | 'EXPIRED' | 'CANCELLED';
      amountPaise: bigint;
      createdAt: Date;
      paidAt: Date;
      expiresAt: Date;
      customerUtr: string;
      utr: string;
      clientOrderId: string;
    }> = {},
  ) {
    counter += 1;
    const tag = `${counter}${Math.random().toString(36).slice(2, 8)}`.toUpperCase();
    return prisma.order.create({
      data: {
        orderNo: `ORD${tag}`,
        clientOrderId: data.clientOrderId ?? `cli-${tag.toLowerCase()}`,
        merchantId,
        environment: data.environment ?? 'LIVE',
        status: data.status ?? 'PENDING',
        amountPaise: data.amountPaise ?? 10_000n,
        createdAt: data.createdAt,
        paidAt: data.paidAt,
        expiresAt: data.expiresAt ?? new Date(Date.now() + DAY),
        customerUtr: data.customerUtr,
        utr: data.utr,
        utrSubmittedAt: data.customerUtr ? new Date() : undefined,
      },
    });
  }

  // ── stats ──────────────────────────────────────────────────────────────────
  describe('GET /v1/merchant/stats', () => {
    const stats = (who: { token: string }, query = '') => http().get(`/v1/merchant/stats${query}`).set(auth(who));

    it('is all zeros for a new merchant, and open to every role', async () => {
      const owner = await signup(app);
      const support = await member(owner, 'SUPPORT');
      for (const who of [owner, support]) {
        const res = await stats(who, '?environment=live').expect(200);
        expect(res.body).toMatchObject({
          environment: 'live',
          paid_today: { count: 0, amount_paise: '0', amount: '0.00' },
          paid_this_month: { count: 0, amount_paise: '0', amount: '0.00' },
          pending_orders: 0,
          awaiting_utr_review: 0,
          failed_webhook_events: 0,
        });
      }
      await http().get('/v1/merchant/stats').expect(401);
      await stats(owner, '?environment=staging').expect(400);
    });

    it('sums paid orders by India time: today, this month, and nothing from before', async () => {
      const owner = await signup(app);
      const now = Date.now();
      const dayStart = startOfIstDay().getTime();
      const monthStart = startOfIstMonth().getTime();
      await order(owner.merchantId, { status: 'PAID', amountPaise: 12_345n, paidAt: new Date(now) });
      await order(owner.merchantId, { status: 'PAID', amountPaise: 5_000n, paidAt: new Date(dayStart + 1000) });
      await order(owner.merchantId, { status: 'PAID', amountPaise: 99_900n, paidAt: new Date(monthStart - HOUR) }); // last month
      const yesterday = dayStart - HOUR;
      const yesterdayIsThisMonth = yesterday >= monthStart;
      await order(owner.merchantId, { status: 'PAID', amountPaise: 7_000n, paidAt: new Date(yesterday) });

      const res = await stats(owner, '?environment=live').expect(200);
      expect(res.body.paid_today).toEqual({ count: 2, amount_paise: '17345', amount: '173.45' });
      expect(res.body.paid_this_month).toEqual(
        yesterdayIsThisMonth
          ? { count: 3, amount_paise: '24345', amount: '243.45' }
          : { count: 2, amount_paise: '17345', amount: '173.45' },
      );
      expect(typeof res.body.paid_today.amount_paise).toBe('string'); // money is never a JSON number
    });

    it('keeps live and sandbox apart, and one merchant’s numbers out of another’s', async () => {
      const owner = await signup(app);
      const other = await signup(app);
      await order(owner.merchantId, { status: 'PAID', amountPaise: 10_000n, paidAt: new Date() });
      await order(owner.merchantId, {
        environment: 'SANDBOX',
        status: 'PAID',
        amountPaise: 20_000n,
        paidAt: new Date(),
      });
      await order(other.merchantId, { status: 'PAID', amountPaise: 30_000n, paidAt: new Date() });

      expect((await stats(owner, '?environment=live').expect(200)).body.paid_today.amount_paise).toBe('10000');
      expect((await stats(owner, '?environment=sandbox').expect(200)).body.paid_today.amount_paise).toBe('20000');
      expect((await stats(other, '?environment=live').expect(200)).body.paid_today.amount_paise).toBe('30000');
    });

    it('counts open pending orders and UTRs waiting for review, not expired or finished ones', async () => {
      const owner = await signup(app);
      await order(owner.merchantId); // open
      await order(owner.merchantId); // open
      await order(owner.merchantId, { customerUtr: '412345678901', expiresAt: new Date(Date.now() - HOUR) }); // due, but under review
      await order(owner.merchantId, { expiresAt: new Date(Date.now() - HOUR) }); // due, nobody reviewing: not open
      await order(owner.merchantId, { status: 'EXPIRED' });
      await order(owner.merchantId, { status: 'PAID', paidAt: new Date() });

      const res = await stats(owner, '?environment=live').expect(200);
      expect(res.body.pending_orders).toBe(3);
      expect(res.body.awaiting_utr_review).toBe(1);
    });

    it('counts failed webhook events of this merchant and environment only', async () => {
      const owner = await signup(app);
      const other = await signup(app);
      const endpoint = (merchantId: string, environment: 'LIVE' | 'SANDBOX') =>
        prisma.webhookEndpoint.create({
          data: { merchantId, environment, url: 'https://hooks.example.com/x', secretEnc: 'enc' },
        });
      const failedRow = (endpointId: string, n: number, status: 'FAILED' | 'DELIVERED' = 'FAILED') =>
        prisma.webhookOutbox.create({
          data: {
            eventId: `evt_${counter++}_${n}`,
            eventType: 'order.paid',
            webhookEndpointId: endpointId,
            body: '{}',
            status,
          },
        });
      const live = await endpoint(owner.merchantId, 'LIVE');
      const sandbox = await endpoint(owner.merchantId, 'SANDBOX');
      const theirs = await endpoint(other.merchantId, 'LIVE');
      await failedRow(live.id, 1);
      await failedRow(live.id, 2);
      await failedRow(live.id, 3, 'DELIVERED');
      await failedRow(sandbox.id, 4);
      await failedRow(theirs.id, 5);

      expect((await stats(owner, '?environment=live').expect(200)).body.failed_webhook_events).toBe(2);
      expect((await stats(owner, '?environment=sandbox').expect(200)).body.failed_webhook_events).toBe(1);
    });
  });

  // ── order search ───────────────────────────────────────────────────────────
  describe('GET /v1/merchant/orders filters', () => {
    const list = (who: { token: string }, query: string) =>
      http().get(`/v1/merchant/orders?environment=live&${query}`).set(auth(who));
    const numbers = async (who: { token: string }, query: string) =>
      ((await list(who, query).expect(200)).body.data as { order_no: string }[]).map((o) => o.order_no);

    it('finds an order by the start of its number, the start of the merchant’s own id, or an exact UTR', async () => {
      const owner = await signup(app);
      const a = await order(owner.merchantId, { clientOrderId: 'Invoice-1001' });
      const b = await order(owner.merchantId, { clientOrderId: 'invoice-2002', customerUtr: '412345678901' });
      const c = await order(owner.merchantId, {
        clientOrderId: 'other-3003',
        status: 'PAID',
        utr: '999999999999',
        paidAt: new Date(),
      });

      expect(await numbers(owner, `q=${a.orderNo}`)).toEqual([a.orderNo]);
      expect(await numbers(owner, `q=${a.orderNo.slice(0, 8).toLowerCase()}`)).toContain(a.orderNo); // order numbers: any case
      expect((await numbers(owner, 'q=invoice')).sort()).toEqual([a.orderNo, b.orderNo].sort()); // start of id, any case
      expect(await numbers(owner, 'q=nvoice')).toEqual([]); // only the start of it
      expect(await numbers(owner, 'q=412345678901')).toEqual([b.orderNo]); // the customer's UTR
      expect(await numbers(owner, 'q=999999999999')).toEqual([c.orderNo]); // the confirmed UTR
      expect(await numbers(owner, 'q=41234567')).toEqual([]); // a UTR is matched whole
    });

    it('limits by IST dates, both ends included, and combines with the other filters', async () => {
      const owner = await signup(app);
      const dayStart = startOfIstDay().getTime();
      const today = istDate(dayStart);
      const old = await order(owner.merchantId, { createdAt: new Date(dayStart - 40 * DAY) });
      const recent = await order(owner.merchantId, {
        createdAt: new Date(dayStart + 1000),
        status: 'PAID',
        paidAt: new Date(),
      });
      const open = await order(owner.merchantId, { createdAt: new Date(dayStart + 2000) });

      expect((await numbers(owner, `from=${today}&to=${today}`)).sort()).toEqual([recent.orderNo, open.orderNo].sort());
      expect(await numbers(owner, `from=${today}&to=${today}&status=paid`)).toEqual([recent.orderNo]);
      expect(await numbers(owner, `to=${istDate(dayStart - 40 * DAY)}`)).toEqual([
        old.orderNo,
      ]);
      expect(await numbers(owner, `from=${today}&to=2000-01-01`)).toEqual([]);
    });

    it('rejects a bad date, and never shows another merchant’s orders', async () => {
      const owner = await signup(app);
      const other = await signup(app);
      await list(owner, 'from=12-11-2026').expect(400);
      await list(owner, 'to=2026-13-45').expect(400);
      const theirs = await order(other.merchantId, { clientOrderId: 'shared-prefix' });
      expect(await numbers(owner, 'q=shared-prefix')).toEqual([]);
      expect(await numbers(other, 'q=shared-prefix')).toEqual([theirs.orderNo]);
    });
  });

  // ── timeline ───────────────────────────────────────────────────────────────
  describe('GET /v1/merchant/orders/:orderNo/timeline', () => {
    const timeline = (who: { token: string }, orderNo: string, environment = 'live') =>
      http().get(`/v1/merchant/orders/${orderNo}/timeline?environment=${environment}`).set(auth(who));

    it('tells the story in time order: created, UTR, review, paid, refund and webhook, and leaves out internals', async () => {
      const owner = await signup(app);
      const base = Date.now() - 10 * HOUR;
      const at = (hours: number) => new Date(base + hours * HOUR);
      const placed = await prisma.order.create({
        data: {
          orderNo: 'ORDTIMELINE1',
          clientOrderId: 'timeline-1',
          merchantId: owner.merchantId,
          environment: 'LIVE',
          status: 'PAID',
          amountPaise: 49_900n,
          createdAt: at(0),
          customerUtr: '412345678901',
          utrSubmittedAt: at(1),
          paidAt: at(3),
          verifiedBy: 'MERCHANT_UTR_REVIEW',
          expiresAt: at(20),
        },
      });
      await prisma.auditLog.createMany({
        data: [
          {
            actorEmail: owner.email,
            action: 'order.utr_approve',
            targetType: 'order',
            targetId: placed.id,
            metadata: { utr: '412345678901' },
            createdAt: at(2),
          },
          {
            actorEmail: 'system:provider',
            action: 'order.internal_noise',
            targetType: 'order',
            targetId: placed.id,
            createdAt: at(2),
          },
        ],
      });
      await prisma.refund.create({
        data: {
          orderId: placed.id,
          amountPaise: 10_000n,
          status: 'PROCESSED',
          idempotencyKey: 'r1',
          reason: 'Customer asked',
          createdAt: at(4),
        },
      });
      const endpoint = await prisma.webhookEndpoint.create({
        data: {
          merchantId: owner.merchantId,
          environment: 'LIVE',
          url: 'https://hooks.example.com/x',
          secretEnc: 'enc',
        },
      });
      await prisma.webhookOutbox.create({
        data: {
          eventId: 'evt_t1',
          eventType: 'order.paid',
          orderId: placed.id,
          webhookEndpointId: endpoint.id,
          body: '{}',
          status: 'DELIVERED',
          attempts: 2,
          deliveredAt: at(5),
        },
      });

      const res = await timeline(owner, placed.orderNo).expect(200);
      const titles = (res.body.data as { title: string }[]).map((e) => e.title);
      expect(titles).toEqual([
        'Order created',
        'Customer submitted a UTR',
        'UTR approved',
        'Paid',
        'Refund of ₹100.00 processed',
        'Webhook order.paid delivered',
      ]);
      const events = res.body.data as { at: string; detail: string | null }[];
      const times = events.map((e) => new Date(e.at).getTime());
      expect([...times].sort((x, y) => x - y)).toEqual(times);
      expect(events[2].detail).toContain(owner.email);
      expect(events[2].detail).toContain('UTR 412345678901');
      expect(events[5].detail).toBe('hooks.example.com · 2 attempts'); // the host, never the whole URL
      expect(JSON.stringify(res.body)).not.toContain('internal_noise');
    });

    it('is open to every role, needs a session, and looks in the environment it is asked for', async () => {
      const owner = await signup(app);
      const support = await member(owner, 'SUPPORT');
      const live = await order(owner.merchantId);
      const sandbox = await order(owner.merchantId, { environment: 'SANDBOX' });

      await timeline(support, live.orderNo).expect(200);
      await http().get(`/v1/merchant/orders/${live.orderNo}/timeline`).expect(401);
      await timeline(owner, sandbox.orderNo, 'live').expect(404);
      await timeline(owner, sandbox.orderNo, 'sandbox').expect(200);
      await timeline(owner, live.orderNo, 'weird').expect(400);
    });

    it('is a 404 for an order that belongs to another merchant', async () => {
      const owner = await signup(app);
      const other = await signup(app);
      const theirs = await order(other.merchantId);
      await timeline(owner, theirs.orderNo).expect(404);
    });
  });

  // ── refunds from the dashboard ─────────────────────────────────────────────
  describe('POST /v1/merchant/orders/:orderNo/refunds', () => {
    /** A live gateway order that is already paid (₹499.00). */
    async function paidOrder() {
      const owner = await signup(app);
      await approve(prisma, owner.merchantId);
      const key = await createKey(app, owner.token, 'live');
      await createGatewayAccount(app, owner.token, 'razorpay');
      const res = await asKey(http().post('/v1/orders'), key)
        .send({ amount: '499', client_order_id: `c-${Math.random().toString(36).slice(2)}` })
        .expect(201);
      const orderNo = res.body.order_no as string;
      await prisma.order.update({
        where: { orderNo },
        data: { status: 'PAID', paidAt: new Date(), verifiedBy: 'PROVIDER', providerTxnId: 'txn_1' },
      });
      return { owner, key, orderNo };
    }
    const refund = (who: { token: string }, orderNo: string, body: object) =>
      http().post(`/v1/merchant/orders/${orderNo}/refunds`).set(auth(who)).send(body);
    let ids = 0;
    const body = (amount: string, id = `dash-${(ids += 1)}`) => ({
      amount,
      client_refund_id: id,
      reason: 'Customer asked',
    });

    it('lets an owner refund, calls the provider once, and writes an audit row naming the person', async () => {
      const { owner, orderNo } = await paidOrder();
      const res = await refund(owner, orderNo, body('100.00')).expect(201);
      expect(res.body).toMatchObject({ order_no: orderNo, amount: '100.00', currency: 'INR', status: 'pending' });
      expect(fake.refundCalls).toHaveLength(1);

      const log = await prisma.auditLog.findFirstOrThrow({ where: { action: 'refund.requested' } });
      expect(log).toMatchObject({ actorId: owner.userId, actorEmail: owner.email, targetId: res.body.refund_id });
    });

    it('answers a repeat of the same client_refund_id with the same refund and no second provider call', async () => {
      const { owner, orderNo } = await paidOrder();
      const first = await refund(owner, orderNo, body('100.00', 'same-1')).expect(201);
      const again = await refund(owner, orderNo, body('100.00', 'same-1')).expect(200);
      expect(again.headers['idempotent-replayed']).toBe('true');
      expect(again.body.refund_id).toBe(first.body.refund_id);
      expect(await prisma.refund.count()).toBe(1);
      expect(fake.refundCalls).toHaveLength(1);
      await refund(owner, orderNo, body('150.00', 'same-1')).expect(422); // same id, different amount
    });

    it('only lets an owner refund; developers and support get 403, and nothing is sent', async () => {
      const { owner, orderNo } = await paidOrder();
      const dev = await member(owner, 'DEVELOPER');
      const support = await member(owner, 'SUPPORT');
      await refund(dev, orderNo, body('10.00')).expect(403);
      await refund(support, orderNo, body('10.00')).expect(403);
      await http().post(`/v1/merchant/orders/${orderNo}/refunds`).send(body('10.00')).expect(401);
      expect(await prisma.refund.count()).toBe(0);
      expect(fake.refundCalls).toHaveLength(0);
    });

    it('lets every role read the refunds of an order', async () => {
      const { owner, orderNo } = await paidOrder();
      const support = await member(owner, 'SUPPORT');
      await refund(owner, orderNo, body('10.00')).expect(201);
      const res = await http().get(`/v1/merchant/orders/${orderNo}/refunds`).set(auth(support)).expect(200);
      expect(res.body.data).toHaveLength(1);
    });

    it('treats another merchant’s order as not found, for both writing and reading', async () => {
      const { orderNo } = await paidOrder();
      const stranger = await signup(app);
      await refund(stranger, orderNo, body('10.00')).expect(404);
      await http().get(`/v1/merchant/orders/${orderNo}/refunds`).set(auth(stranger)).expect(404);
      expect(await prisma.refund.count()).toBe(0);
    });

    it('refuses sandbox orders, unpaid orders and payments that did not go through a gateway', async () => {
      const { owner, orderNo } = await paidOrder();
      const sandbox = await order(owner.merchantId, { environment: 'SANDBOX', status: 'PAID', paidAt: new Date() });
      await refund(owner, sandbox.orderNo, body('10.00')).expect(404); // refunds only look in live
      const unpaid = await order(owner.merchantId);
      await refund(owner, unpaid.orderNo, body('10.00')).expect(422);
      await prisma.order.update({ where: { orderNo }, data: { providerTxnId: null } });
      await refund(owner, orderNo, body('10.00')).expect(422); // a manual UPI payment: pay it back by hand
      expect(fake.refundCalls).toHaveLength(0);
    });

    it('checks the input before doing anything', async () => {
      const { owner, orderNo } = await paidOrder();
      await refund(owner, orderNo, { amount: '0', client_refund_id: 'a' }).expect(400);
      await refund(owner, orderNo, { amount: '10.00' }).expect(400);
      await refund(owner, orderNo, { amount: '10.00', client_refund_id: 'bad id!' }).expect(400);
      expect(await prisma.refund.count()).toBe(0);
    });

    it('never refunds more than the order, even for two refunds sent at the same moment', async () => {
      const { owner, orderNo } = await paidOrder(); // ₹499.00
      const results = await Promise.all([
        refund(owner, orderNo, body('300.00')),
        refund(owner, orderNo, body('300.00')),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 422]);
      expect(await prisma.refund.count()).toBe(1);
      expect(fake.refundCalls).toHaveLength(1);
    });
  });
});
