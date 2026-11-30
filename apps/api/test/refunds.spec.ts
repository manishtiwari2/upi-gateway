import { Logger, type INestApplication } from '@nestjs/common';
import request from 'supertest';
import { ProviderRegistry, type ProviderRefundResult } from '../src/providers/payment-provider';
import { ProviderError } from '../src/providers/provider-error';
import { RefundReconcileService } from '../src/refunds/refund-reconcile.service';
import type { PrismaService } from '../src/prisma/prisma.service';
import { FakeProvider } from './fake-provider';
import {
  approve,
  asKey,
  createAccount,
  createApp,
  createGatewayAccount,
  createKey,
  duringMerchantSuspension,
  resetDatabase,
  signup,
} from './helpers';

const processed = (id = 'prf_1'): ProviderRefundResult => ({ status: 'processed', providerRefundId: id, raw: {} });
const pending = (id: string | null = 'prf_1'): ProviderRefundResult => ({
  status: 'pending',
  providerRefundId: id,
  raw: {},
});
/** The provider positively says there is no such refund. */
const notFound = (): ProviderRefundResult => ({ status: 'pending', notFound: true, providerRefundId: null, raw: {} });
const failed = (): ProviderRefundResult => ({ status: 'failed', providerRefundId: null, raw: {} });
const timeout = () => {
  throw new Error('provider timeout');
};
const httpError = (status: number) => () => {
  throw new ProviderError('http', status);
};

describe('Refunds', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let reconcile: RefundReconcileService;
  const fake = new FakeProvider('RAZORPAY');

  beforeAll(async () => {
    ({ app, prisma } = await createApp());
    app.get(ProviderRegistry).register(fake);
    reconcile = app.get(RefundReconcileService);
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase(prisma);
    fake.reset();
  });

  const server = () => app.getHttpServer();
  const refundOf = (id: string) => prisma.refund.findUniqueOrThrow({ where: { id } });
  const refundCount = () => prisma.refund.count();

  async function merchant(environment: 'live' | 'sandbox' = 'live') {
    const owner = await signup(app);
    await approve(prisma, owner.merchantId);
    return { owner, key: await createKey(app, owner.token, environment) };
  }

  /** A live gateway order that is already paid (₹499.00). */
  async function paidOrder() {
    const m = await merchant();
    await createGatewayAccount(app, m.owner.token, 'razorpay');
    const res = await asKey(request(server()).post('/v1/orders'), m.key)
      .send({ amount: '499', client_order_id: `c-${Math.random().toString(36).slice(2)}` })
      .expect(201);
    const orderNo = res.body.order_no as string;
    await prisma.order.update({
      where: { orderNo },
      data: { status: 'PAID', paidAt: new Date(), verifiedBy: 'PROVIDER', providerTxnId: 'txn_1' },
    });
    return { ...m, orderNo };
  }

  const refundIt = (m: { key: { key: string; secret: string } }, orderNo: string, body: object) =>
    asKey(request(server()).post(`/v1/orders/${orderNo}/refunds`), m.key).send(body);
  const backdate = (id: string, patch: { createdAt?: number; sentAt?: number | null; lastCheckedAt?: number | null }) =>
    prisma.refund.update({
      where: { id },
      data: {
        createdAt: patch.createdAt === undefined ? undefined : new Date(Date.now() - patch.createdAt),
        sentAt:
          patch.sentAt === undefined ? undefined : patch.sentAt === null ? null : new Date(Date.now() - patch.sentAt),
        lastCheckedAt:
          patch.lastCheckedAt === undefined
            ? undefined
            : patch.lastCheckedAt === null
              ? null
              : new Date(Date.now() - patch.lastCheckedAt),
      },
    });

  describe('POST /v1/orders/:orderNo/refunds', () => {
    it('asks the provider once, with our refund id, and returns the final answer', async () => {
      const o = await paidOrder();
      fake.refundAnswer = () => processed('prf_9');
      const res = await refundIt(o, o.orderNo, { amount: '100.50', client_refund_id: 'r1', reason: 'damaged' }).expect(
        201,
      );
      expect(res.body).toMatchObject({
        order_no: o.orderNo,
        client_refund_id: 'r1',
        amount: '100.50',
        currency: 'INR',
        status: 'processed',
        reason: 'damaged',
      });
      expect(fake.refundCalls).toEqual([res.body.refund_id]);
      const row = await refundOf(res.body.refund_id);
      expect(row).toMatchObject({ status: 'PROCESSED', providerRefundId: 'prf_9', amountPaise: 10_050n });
      expect(row.sentAt).not.toBeNull();
      expect(await prisma.auditLog.count({ where: { action: 'refund.requested' } })).toBe(1);
      expect(await prisma.auditLog.count({ where: { action: 'refund.processed' } })).toBe(1);
      expect(JSON.stringify(res.body)).not.toContain('sentAt');
    });

    it('returns the same refund for the same client_refund_id and never asks the provider again', async () => {
      const o = await paidOrder();
      fake.refundAnswer = () => pending();
      const first = await refundIt(o, o.orderNo, { amount: '100', client_refund_id: 'r1' }).expect(201);
      const again = await refundIt(o, o.orderNo, { amount: '100', client_refund_id: 'r1' }).expect(200);
      expect(again.headers['idempotent-replayed']).toBe('true');
      expect(again.body.refund_id).toBe(first.body.refund_id);
      expect(fake.refundCalls).toHaveLength(1);
      expect(await refundCount()).toBe(1);
      // The same reference with another amount is a mistake, not a new refund.
      await refundIt(o, o.orderNo, { amount: '101', client_refund_id: 'r1' }).expect(422);
      expect(await refundCount()).toBe(1);
    });

    it('never refunds more than the order amount; pending refunds count, failed ones free their share', async () => {
      const o = await paidOrder();
      fake.refundAnswer = () => pending();
      await refundIt(o, o.orderNo, { amount: '300', client_refund_id: 'a' }).expect(201);
      await refundIt(o, o.orderNo, { amount: '199.01', client_refund_id: 'b' }).expect(422); // 1 paisa too much
      const exact = await refundIt(o, o.orderNo, { amount: '199', client_refund_id: 'c' }).expect(201);
      await refundIt(o, o.orderNo, { amount: '0.01', client_refund_id: 'd' }).expect(422); // nothing left

      // A refund the provider clearly refused frees its amount.
      await prisma.refund.update({ where: { id: exact.body.refund_id as string }, data: { status: 'FAILED' } });
      await refundIt(o, o.orderNo, { amount: '199', client_refund_id: 'e' }).expect(201);
    });

    it('creates one refund when identical requests arrive together, and never over-refunds under a race', async () => {
      const o = await paidOrder();
      fake.refundAnswer = () => pending();
      const same = await Promise.all(
        Array.from({ length: 5 }, () => refundIt(o, o.orderNo, { amount: '100', client_refund_id: 'same' })),
      );
      expect(same.every((r) => r.status === 201 || r.status === 200)).toBe(true);
      expect(await refundCount()).toBe(1);
      expect(fake.refundCalls).toHaveLength(1);

      // Different references racing for what is left (₹399): two of the five ₹150 refunds fit, three are refused.
      const race = await Promise.all(
        Array.from({ length: 5 }, (_, i) => refundIt(o, o.orderNo, { amount: '150', client_refund_id: `race${i}` })),
      );
      expect(race.filter((r) => r.status === 201)).toHaveLength(2);
      expect(race.filter((r) => r.status === 422)).toHaveLength(3);
      const total = await prisma.refund.aggregate({ _sum: { amountPaise: true } });
      expect(total._sum.amountPaise).toBeLessThanOrEqual(49_900n);
    });

    it('refuses what cannot be refunded here, and hides other merchants orders', async () => {
      const o = await paidOrder();
      const other = await merchant();
      await refundIt(other, o.orderNo, { amount: '10', client_refund_id: 'x' }).expect(404);

      await prisma.order.update({ where: { orderNo: o.orderNo }, data: { status: 'PENDING' } });
      await refundIt(o, o.orderNo, { amount: '10', client_refund_id: 'x' }).expect(422); // not paid

      // Manual UPI: we never hold the money, so there is nothing for us to refund.
      const manual = await merchant();
      await createAccount(app, manual.owner.token);
      const created = await asKey(request(server()).post('/v1/orders'), manual.key)
        .send({ amount: '10', client_order_id: 'm1' })
        .expect(201);
      await prisma.order.update({ where: { orderNo: created.body.order_no as string }, data: { status: 'PAID' } });
      await refundIt(manual, created.body.order_no as string, { amount: '10', client_refund_id: 'x' }).expect(422);

      // Sandbox orders have no real payment.
      const sandbox = await merchant('sandbox');
      await createAccount(app, sandbox.owner.token);
      const sandboxOrder = await asKey(request(server()).post('/v1/orders'), sandbox.key)
        .send({ amount: '10', client_order_id: 's1' })
        .expect(201);
      await refundIt(sandbox, sandboxOrder.body.order_no as string, { amount: '10', client_refund_id: 'x' }).expect(
        422,
      );

      expect(await refundCount()).toBe(0);
      expect(fake.refundCalls).toHaveLength(0);
    });

    it('allows at most ten refunds per order', async () => {
      const o = await paidOrder();
      fake.refundAnswer = () => pending();
      for (let i = 0; i < 10; i += 1) {
        await refundIt(o, o.orderNo, { amount: '1', client_refund_id: `r${i}` }).expect(201);
      }
      await refundIt(o, o.orderNo, { amount: '1', client_refund_id: 'one-too-many' }).expect(422);
      expect(await refundCount()).toBe(10);
      // A repeat of an existing one is still just a replay.
      await refundIt(o, o.orderNo, { amount: '1', client_refund_id: 'r3' }).expect(200);
    });

    it('refuses a dashboard refund while the merchant is suspended', async () => {
      const o = await paidOrder();
      await prisma.merchant.update({ where: { id: o.owner.merchantId }, data: { status: 'SUSPENDED' } });
      await request(server())
        .post(`/v1/merchant/orders/${o.orderNo}/refunds`)
        .set('Authorization', `Bearer ${o.owner.token}`)
        .send({ amount: '10', client_refund_id: 'r1' })
        .expect(403);
      expect(await refundCount()).toBe(0);
    });

    it.each(['API key', 'dashboard'])('waits for an in-progress suspension before a %s refund', async (entry) => {
      const o = await paidOrder();
      const body = { amount: '10', client_refund_id: 'r1' };
      const response = await duringMerchantSuspension(prisma, o.owner.merchantId, () =>
        entry === 'API key'
          ? refundIt(o, o.orderNo, body)
          : request(server())
              .post(`/v1/merchant/orders/${o.orderNo}/refunds`)
              .set('Authorization', `Bearer ${o.owner.token}`)
              .send(body),
      );
      expect(response.status).toBe(403);
      expect(await refundCount()).toBe(0);
      expect(fake.refundCalls).toHaveLength(0);
      expect(await prisma.auditLog.count({ where: { action: 'refund.requested' } })).toBe(0);
    });

    it('records who asked, for which merchant and from where, in the audit log', async () => {
      const o = await paidOrder();
      fake.refundAnswer = () => processed();
      const res = await refundIt(o, o.orderNo, { amount: '10', client_refund_id: 'r1' }).expect(201);
      const rows = await prisma.auditLog.findMany({ where: { targetId: res.body.refund_id as string } });
      expect(rows.map((r) => r.action).sort()).toEqual(['refund.processed', 'refund.requested']);
      const requested = rows.find((r) => r.action === 'refund.requested')!;
      expect(requested.ip).toBeTruthy();
      expect(requested.actorEmail).toMatch(/^api-key:/);
      expect(requested.metadata).toMatchObject({ environment: 'LIVE', orderNo: o.orderNo, clientRefundId: 'r1' });
      const merchantId = (await prisma.order.findUniqueOrThrow({ where: { orderNo: o.orderNo } })).merchantId;
      for (const row of rows) expect(row.metadata).toMatchObject({ merchantId });
    });

    it('validates the body', async () => {
      const o = await paidOrder();
      for (const body of [
        {},
        { amount: '10' },
        { amount: '0', client_refund_id: 'x' },
        { amount: '-5', client_refund_id: 'x' },
        { amount: '10.999', client_refund_id: 'x' },
        { amount: 10, client_refund_id: 'x' },
        { amount: '10', client_refund_id: 'has space' },
        { amount: '10', client_refund_id: 'x', extra: 1, reason: '' },
      ]) {
        await refundIt(o, o.orderNo, body).expect(400);
      }
      expect(await refundCount()).toBe(0);
    });
  });

  describe('when the provider does not give a clear answer', () => {
    it('keeps the refund pending and counted, and asks the provider before sending again', async () => {
      const o = await paidOrder();
      fake.refundAnswer = timeout;
      const res = await refundIt(o, o.orderNo, { amount: '100', client_refund_id: 'r1' }).expect(201);
      expect(res.body.status).toBe('pending');
      const id = res.body.refund_id as string;
      expect(await refundOf(id)).toMatchObject({ status: 'PENDING' });
      // It still counts against the refundable amount.
      await refundIt(o, o.orderNo, { amount: '400', client_refund_id: 'r2' }).expect(422);

      // The provider did create it after all: the job learns the result by LOOKING, not by sending again.
      fake.checkRefundAnswer = () => processed('prf_late');
      expect(await reconcile.reconcileOnce()).toBe(1);
      expect(fake.refundCalls).toHaveLength(1);
      expect(fake.checkRefundCalls).toEqual([id]);
      expect(await refundOf(id)).toMatchObject({ status: 'PROCESSED', providerRefundId: 'prf_late' });
    });

    it('sends again only when the provider has no record of it, and only after a wait, with the same refund id', async () => {
      const o = await paidOrder();
      fake.refundAnswer = timeout;
      const id = (
        (await refundIt(o, o.orderNo, { amount: '100', client_refund_id: 'r1' }).expect(201)).body as {
          refund_id: string;
        }
      ).refund_id;

      fake.checkRefundAnswer = notFound;
      await backdate(id, { lastCheckedAt: 120_000, sentAt: 60_000 });
      await reconcile.reconcileOnce();
      expect(fake.refundCalls).toHaveLength(1); // sent a minute ago: too soon to send again

      await backdate(id, { lastCheckedAt: 120_000, sentAt: 10 * 60_000 });
      fake.refundAnswer = () => processed('prf_2');
      await reconcile.reconcileOnce();
      expect(fake.refundCalls).toEqual([id, id]);
      expect(await refundOf(id)).toMatchObject({ status: 'PROCESSED', providerRefundId: 'prf_2' });
    });

    it('never sends again after an outage, a throttle or a vague answer: only a positive "no such refund" counts', async () => {
      const o = await paidOrder();
      fake.refundAnswer = timeout;
      const id = (
        (await refundIt(o, o.orderNo, { amount: '100', client_refund_id: 'r1' }).expect(201)).body as {
          refund_id: string;
        }
      ).refund_id;

      for (const answer of [timeout, httpError(429), httpError(503), () => pending(null)]) {
        fake.checkRefundAnswer = answer; // errors, or "pending" with no id and no notFound
        await backdate(id, { lastCheckedAt: 120_000, sentAt: 30 * 60_000 });
        await reconcile.reconcileOnce();
      }
      expect(fake.refundCalls).toHaveLength(1);
      expect((await refundOf(id)).status).toBe('PENDING');
    });

    it('believes a refusal only after a lookup finds no such refund (a "duplicate" answer is not a failure)', async () => {
      const o = await paidOrder();
      // The provider answers the (re)send with a refusal, but the refund exists: it is processed / in progress.
      fake.refundAnswer = failed;
      fake.checkRefundAnswer = () => processed('prf_dup');
      const a = await refundIt(o, o.orderNo, { amount: '10', client_refund_id: 'a' }).expect(201);
      expect(a.body.status).toBe('processed');

      fake.checkRefundAnswer = () => pending('prf_busy');
      const b = await refundIt(o, o.orderNo, { amount: '10', client_refund_id: 'b' }).expect(201);
      expect(b.body.status).toBe('pending');

      // The lookup cannot be made: unknown, so the refund stays open and counted.
      fake.checkRefundAnswer = timeout;
      const c = await refundIt(o, o.orderNo, { amount: '10', client_refund_id: 'c' }).expect(201);
      expect(c.body.status).toBe('pending');

      // The lookup positively finds nothing: the refusal is real and the amount is free again.
      fake.checkRefundAnswer = notFound;
      const d = await refundIt(o, o.orderNo, { amount: '10', client_refund_id: 'd' }).expect(201);
      expect(d.body.status).toBe('failed');
    });

    it('treats an HTTP refusal like a "failed" answer (confirmed by a lookup), and an outage as unknown', async () => {
      const o = await paidOrder();
      fake.checkRefundAnswer = notFound;
      fake.refundAnswer = httpError(400);
      const refused = await refundIt(o, o.orderNo, { amount: '10', client_refund_id: 'a' }).expect(201);
      expect(refused.body.status).toBe('failed');

      fake.checkRefundAnswer = () => processed('prf_x'); // ...but the refund is there
      const there = await refundIt(o, o.orderNo, { amount: '10', client_refund_id: 'b' }).expect(201);
      expect(there.body.status).toBe('processed');

      for (const status of [401, 403, 429, 500, 503]) {
        fake.refundAnswer = httpError(status);
        const res = await refundIt(o, o.orderNo, { amount: '10', client_refund_id: `e${status}` }).expect(201);
        expect(res.body.status).toBe('pending'); // not a refusal: nobody knows
      }
    });

    it('sends at most three times, then leaves it to a human with one alert', async () => {
      const o = await paidOrder();
      fake.refundAnswer = timeout;
      const id = (
        (await refundIt(o, o.orderNo, { amount: '100', client_refund_id: 'r1' }).expect(201)).body as {
          refund_id: string;
        }
      ).refund_id;
      fake.checkRefundAnswer = notFound;
      const spy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      try {
        for (let i = 0; i < 6; i += 1) {
          await backdate(id, { lastCheckedAt: 120_000, sentAt: 30 * 60_000 });
          await reconcile.reconcileOnce();
        }
        expect(fake.refundCalls).toEqual([id, id, id]);
        const alerts = spy.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('ACTION NEEDED'));
        expect(alerts).toHaveLength(1);
        expect(alerts[0]).toContain(id);
      } finally {
        spy.mockRestore();
      }
      expect(await refundOf(id)).toMatchObject({ status: 'PENDING', attempts: 3 });
      expect(await prisma.auditLog.count({ where: { action: 'refund.send_exhausted' } })).toBe(1);
    });

    it('raises the 24-hour alert even when every provider call fails', async () => {
      const o = await paidOrder();
      fake.refundAnswer = timeout;
      const id = (
        (await refundIt(o, o.orderNo, { amount: '100', client_refund_id: 'r1' }).expect(201)).body as {
          refund_id: string;
        }
      ).refund_id;
      fake.checkRefundAnswer = timeout;
      const spy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      try {
        await backdate(id, { createdAt: 25 * 3_600_000, lastCheckedAt: 20 * 60_000 });
        await reconcile.reconcileOnce();
        expect(spy.mock.calls.filter((c) => String(c[0]).includes('ACTION NEEDED'))).toHaveLength(1);
      } finally {
        spy.mockRestore();
      }
    });

    it('checks refunds that are due even when older refunds that are not due fill the queue', async () => {
      const o = await paidOrder();
      fake.refundAnswer = timeout;
      const idOf = async (key: string) =>
        (
          (await refundIt(o, o.orderNo, { amount: '10', client_refund_id: key }).expect(201)).body as {
            refund_id: string;
          }
        ).refund_id;
      const old = await idOf('old');
      const fresh = await idOf('fresh');
      fake.checkRefundAnswer = () => pending();
      await backdate(old, { createdAt: 2 * 3_600_000, lastCheckedAt: 120_000 }); // old: checked every 15 minutes
      await backdate(fresh, { createdAt: 10 * 60_000, lastCheckedAt: 61_000 }); // recent: due every minute
      expect(await reconcile.reconcileOnce(new Date(), 1)).toBe(1);
      expect(fake.checkRefundCalls).toEqual([fresh]);
    });

    it('does not ask more than once per interval, even with overlapping runs', async () => {
      const o = await paidOrder();
      fake.refundAnswer = timeout;
      const id = (
        (await refundIt(o, o.orderNo, { amount: '100', client_refund_id: 'r1' }).expect(201)).body as {
          refund_id: string;
        }
      ).refund_id;
      fake.checkRefundAnswer = () => pending();
      await backdate(id, { lastCheckedAt: null });
      await Promise.all([reconcile.reconcileOnce(), reconcile.reconcileOnce(), reconcile.reconcileOnce()]);
      expect(fake.checkRefundCalls).toHaveLength(1);
    });

    it('only an explicit "failed" answer frees the amount; errors and silence never do', async () => {
      const o = await paidOrder();
      fake.refundAnswer = timeout;
      const id = (
        (await refundIt(o, o.orderNo, { amount: '499', client_refund_id: 'r1' }).expect(201)).body as {
          refund_id: string;
        }
      ).refund_id;

      fake.checkRefundAnswer = timeout;
      await backdate(id, { lastCheckedAt: 120_000 });
      await reconcile.reconcileOnce();
      expect((await refundOf(id)).status).toBe('PENDING');
      await refundIt(o, o.orderNo, { amount: '1', client_refund_id: 'r2' }).expect(422);

      fake.checkRefundAnswer = () => ({ status: 'failed', providerRefundId: 'prf_f', raw: {} });
      await backdate(id, { lastCheckedAt: 120_000 });
      await reconcile.reconcileOnce();
      expect((await refundOf(id)).status).toBe('FAILED');
      await refundIt(o, o.orderNo, { amount: '499', client_refund_id: 'r3' }).expect(201);
    });

    it('sends a refund that was saved but never sent, once it is past the grace period', async () => {
      const o = await paidOrder();
      fake.refundAnswer = timeout;
      const id = (
        (await refundIt(o, o.orderNo, { amount: '100', client_refund_id: 'r1' }).expect(201)).body as {
          refund_id: string;
        }
      ).refund_id;
      await backdate(id, { sentAt: null, lastCheckedAt: null, createdAt: 5_000 });
      await reconcile.reconcileOnce();
      expect(fake.refundCalls).toHaveLength(1); // created 5 s ago: its own request may still be sending it

      fake.refundAnswer = () => processed('prf_3');
      await backdate(id, { sentAt: null, lastCheckedAt: 120_000, createdAt: 120_000 });
      await reconcile.reconcileOnce();
      expect(fake.refundCalls).toEqual([id, id]);
      expect(await refundOf(id)).toMatchObject({ status: 'PROCESSED' });
    });

    it('never changes a final refund, and raises one alert for a refund pending over 24 hours', async () => {
      const o = await paidOrder();
      fake.refundAnswer = () => processed('prf_ok');
      const done = (
        (await refundIt(o, o.orderNo, { amount: '100', client_refund_id: 'done' }).expect(201)).body as {
          refund_id: string;
        }
      ).refund_id;
      fake.checkRefundAnswer = () => ({ status: 'failed', providerRefundId: null, raw: {} });
      await backdate(done, { lastCheckedAt: 120_000 });
      await reconcile.reconcileOnce();
      expect((await refundOf(done)).status).toBe('PROCESSED'); // final stays final

      fake.refundAnswer = () => pending();
      const stuck = (
        (await refundIt(o, o.orderNo, { amount: '100', client_refund_id: 'stuck' }).expect(201)).body as {
          refund_id: string;
        }
      ).refund_id;
      fake.checkRefundAnswer = () => pending();
      const spy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      try {
        for (let i = 0; i < 2; i += 1) {
          await backdate(stuck, { createdAt: 25 * 3_600_000, lastCheckedAt: 20 * 60_000 });
          await reconcile.reconcileOnce();
        }
        const alerts = spy.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('ACTION NEEDED'));
        expect(alerts).toHaveLength(1);
        expect(alerts[0]).toContain(stuck);
      } finally {
        spy.mockRestore();
      }
      expect((await refundOf(stuck)).status).toBe('PENDING'); // never failed automatically
      expect(await prisma.auditLog.count({ where: { action: 'refund.stuck' } })).toBe(1);
    });

    it('does nothing from its own timer while tests run', async () => {
      const o = await paidOrder();
      fake.refundAnswer = timeout;
      await refundIt(o, o.orderNo, { amount: '100', client_refund_id: 'r1' }).expect(201);
      await reconcile.run();
      expect(fake.checkRefundCalls).toHaveLength(0);
    });
  });

  describe('reading refunds', () => {
    it('lists an orders refunds and shows one, only to the merchant that owns them', async () => {
      const o = await paidOrder();
      fake.refundAnswer = () => pending();
      const a = await refundIt(o, o.orderNo, { amount: '100', client_refund_id: 'a' }).expect(201);
      await refundIt(o, o.orderNo, { amount: '50', client_refund_id: 'b' }).expect(201);

      const list = await asKey(request(server()).get(`/v1/orders/${o.orderNo}/refunds`), o.key).expect(200);
      expect(list.body.data.map((r: { client_refund_id: string }) => r.client_refund_id)).toEqual(['a', 'b']);
      const one = await asKey(request(server()).get(`/v1/refunds/${a.body.refund_id}`), o.key).expect(200);
      expect(one.body.refund_id).toBe(a.body.refund_id);

      const other = await merchant();
      await asKey(request(server()).get(`/v1/refunds/${a.body.refund_id}`), other.key).expect(404);
      await asKey(request(server()).get(`/v1/orders/${o.orderNo}/refunds`), other.key).expect(404);
      await request(server()).get(`/v1/refunds/${a.body.refund_id}`).expect(401);
    });
  });
});
