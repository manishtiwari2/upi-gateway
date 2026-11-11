import type { INestApplication } from '@nestjs/common';
import type { Environment } from '@prisma/client';
import { WEBHOOK_API_VERSION } from '@upi/shared';
import request from 'supertest';
import { ExpiryService } from '../src/orders/expiry.service';
import { PaymentEvidenceService } from '../src/providers/payment-evidence.service';
import { ProviderRegistry, type ProviderEvidence } from '../src/providers/payment-provider';
import type { PrismaService } from '../src/prisma/prisma.service';
import { WebhookEventsService } from '../src/webhooks/webhook-events.service';
import { FakeProvider } from './fake-provider';
import {
  approve,
  asKey,
  createAccount,
  createApp,
  createGatewayAccount,
  createKey,
  resetDatabase,
  signup,
} from './helpers';

type Key = { key: string; secret: string };

describe('Webhook events: transactional outbox', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let events: WebhookEventsService;
  const fake = new FakeProvider('RAZORPAY');

  beforeAll(async () => {
    ({ app, prisma } = await createApp());
    app.get(ProviderRegistry).register(fake);
    events = app.get(WebhookEventsService);
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase(prisma);
    fake.reset();
  });

  const server = () => app.getHttpServer();
  const outbox = () => prisma.webhookOutbox.findMany({ orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
  const types = async () => (await outbox()).map((row) => row.eventType);
  const bodyOf = (row: { body: string }) => JSON.parse(row.body);

  async function merchant(environment: 'live' | 'sandbox' = 'live', withAccount = true) {
    const owner = await signup(app);
    await approve(prisma, owner.merchantId);
    const key = await createKey(app, owner.token, environment);
    if (environment === 'live' && withAccount) await createAccount(app, owner.token);
    return { ...owner, key };
  }

  const endpoint = (
    merchantId: string,
    overrides: Partial<{ environment: Environment; events: string[]; active: boolean; url: string }> = {},
  ) =>
    prisma.webhookEndpoint.create({
      data: { merchantId, environment: 'LIVE', url: 'https://hooks.example.com/a', secretEnc: 'enc', ...overrides },
    });

  async function newOrder(key: Key, body: Record<string, unknown> = {}) {
    const res = await asKey(request(server()).post('/v1/orders'), key)
      .send({ amount: '499', client_order_id: `c-${Math.random().toString(36).slice(2)}`, ...body })
      .expect(201);
    return res.body as { order_no: string };
  }
  const cancel = (key: Key, ref: string) => asKey(request(server()).post(`/v1/orders/${ref}/cancel`), key);
  const backdate = (orderNo: string, ms: number) =>
    prisma.order.update({ where: { orderNo }, data: { expiresAt: new Date(Date.now() - ms) } });

  describe('payload and fan-out', () => {
    it('writes one outbox row per matching active endpoint, with one shared event id and the exact signed body', async () => {
      const m = await merchant();
      const a = await endpoint(m.merchantId);
      const b = await endpoint(m.merchantId, { url: 'https://hooks.example.com/b' });
      const { order_no } = await newOrder(m.key);

      await cancel(m.key, order_no).expect(200);

      const rows = await outbox();
      expect(rows).toHaveLength(2);
      expect(rows.map((r) => r.webhookEndpointId).sort()).toEqual([a.id, b.id].sort());
      expect(new Set(rows.map((r) => r.eventId)).size).toBe(1);
      expect(new Set(rows.map((r) => r.body)).size).toBe(1);
      expect(rows[0]).toMatchObject({ eventType: 'order.cancelled', status: 'PENDING', attempts: 0 });

      const payload = bodyOf(rows[0]);
      expect(payload).toMatchObject({
        id: rows[0].eventId,
        type: 'order.cancelled',
        api_version: WEBHOOK_API_VERSION,
        environment: 'live',
        data: { order: { order_no, status: 'cancelled', amount: '499.00' } },
      });
      expect(payload.id).toMatch(/^evt_[0-9a-f]{32}$/);
      expect(new Date(payload.created_at).toString()).not.toBe('Invalid Date');
      // Nothing private: no provider credentials, no merchant internals.
      expect(rows[0].body).not.toMatch(/secret|merchantId|credentials|providerResponse/i);
    });

    it('records nothing when no endpoint listens', async () => {
      const m = await merchant();
      const { order_no } = await newOrder(m.key);
      await cancel(m.key, order_no).expect(200);
      expect(await outbox()).toHaveLength(0);
    });

    it('skips endpoints that are inactive, subscribed to other types, or belong to another merchant', async () => {
      const m = await merchant();
      const other = await merchant();
      await endpoint(m.merchantId, { active: false });
      await endpoint(m.merchantId, { events: ['order.paid'] });
      await endpoint(other.merchantId);
      const wanted = await endpoint(m.merchantId, { events: ['order.cancelled', 'order.expired'] });
      const all = await endpoint(m.merchantId, { events: [] }); // empty = every event

      const { order_no } = await newOrder(m.key);
      await cancel(m.key, order_no).expect(200);

      const rows = await outbox();
      expect(rows.map((r) => r.webhookEndpointId).sort()).toEqual([wanted.id, all.id].sort());
    });
  });

  describe('state changes', () => {
    it('cancel: one event; a failed or repeated cancel adds none', async () => {
      const m = await merchant();
      await endpoint(m.merchantId);
      const { order_no } = await newOrder(m.key);

      await cancel(m.key, order_no).expect(200);
      await cancel(m.key, order_no).expect(409);
      expect(await types()).toEqual(['order.cancelled']);
    });

    it('two cancels at the same time: exactly one event', async () => {
      const m = await merchant();
      await endpoint(m.merchantId);
      const { order_no } = await newOrder(m.key);

      const results = await Promise.all([cancel(m.key, order_no), cancel(m.key, order_no)]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(await types()).toEqual(['order.cancelled']);
    });

    it('expiry on read: one order.expired, and reading again adds none', async () => {
      const m = await merchant();
      await endpoint(m.merchantId);
      const { order_no } = await newOrder(m.key);
      await backdate(order_no, 1000);

      const read = () => asKey(request(server()).get(`/v1/orders/${order_no}`), m.key).expect(200);
      expect((await read()).body.status).toBe('expired');
      await read();
      expect(await types()).toEqual(['order.expired']);
    });

    it('batch expiry: one event per expired order across several batches, none for orders that must not expire', async () => {
      const m = await merchant();
      await endpoint(m.merchantId);
      const total = 1010; // more than two batches of 500
      const past = new Date(Date.now() - 60_000);
      await prisma.order.createMany({
        data: Array.from({ length: total }, (_, i) => ({
          orderNo: `ORDBATCH${String(i).padStart(10, '0')}`,
          merchantId: m.merchantId,
          environment: 'LIVE' as const,
          clientOrderId: `batch-${i}`,
          amountPaise: 10_000n,
          expiresAt: past,
        })),
      });
      // Not due yet, and due but waiting for a UTR review: neither may expire.
      await prisma.order.create({
        data: {
          orderNo: 'ORDNOTDUE0000000001',
          merchantId: m.merchantId,
          environment: 'LIVE',
          clientOrderId: 'not-due',
          amountPaise: 10_000n,
          expiresAt: new Date(Date.now() + 3_600_000),
        },
      });
      await prisma.order.create({
        data: {
          orderNo: 'ORDREVIEW0000000001',
          merchantId: m.merchantId,
          environment: 'LIVE',
          clientOrderId: 'in-review',
          amountPaise: 10_000n,
          expiresAt: past,
          customerUtr: '412345678901',
        },
      });

      const result = await app.get(ExpiryService).expireDue();
      expect(result.expired).toBe(total);

      const rows = await outbox();
      expect(rows).toHaveLength(total);
      expect(new Set(rows.map((r) => r.orderId)).size).toBe(total);
      expect(rows.every((r) => r.eventType === 'order.expired')).toBe(true);
      expect(await prisma.order.count({ where: { status: 'PENDING' } })).toBe(2);

      // Running it again finds nothing new.
      expect((await app.get(ExpiryService).expireDue()).expired).toBe(0);
      expect(await outbox()).toHaveLength(total);
    }, 180_000);

    it('UTR flow: submitted, rejected, submitted again, then approved (paid)', async () => {
      const m = await merchant();
      await endpoint(m.merchantId);
      const { order_no } = await newOrder(m.key);
      const submit = (utr: string) => request(server()).post(`/v1/checkout/${order_no}/utr`).send({ utr });
      const auth = { Authorization: `Bearer ${m.token}` };

      await submit('412345678901').expect(200);
      await request(server())
        .post(`/v1/merchant/orders/${order_no}/reject-utr`)
        .set(auth)
        .send({ reason: 'Not in statement' })
        .expect(200);
      await submit('412345678902').expect(200);
      await request(server())
        .post(`/v1/merchant/orders/${order_no}/approve-utr`)
        .set(auth)
        .send({ utr: '412345678902', amount_received: '499' })
        .expect(200);

      expect(await types()).toEqual(['order.utr_submitted', 'order.utr_rejected', 'order.utr_submitted', 'order.paid']);
      const rows = await outbox();
      expect(bodyOf(rows[1]).data.order.utr_review).toMatchObject({ last_rejection_reason: 'Not in statement' });
      expect(bodyOf(rows[2]).data.order.utr_review).toMatchObject({ awaiting_review: true });
      expect(bodyOf(rows[3]).data.order).toMatchObject({ status: 'paid', verified_by: 'merchant_utr_review' });
    });

    it('a rejected approval (wrong UTR) creates no event', async () => {
      const m = await merchant();
      await endpoint(m.merchantId);
      const { order_no } = await newOrder(m.key);
      await request(server()).post(`/v1/checkout/${order_no}/utr`).send({ utr: '412345678901' }).expect(200);
      await request(server())
        .post(`/v1/merchant/orders/${order_no}/approve-utr`)
        .set('Authorization', `Bearer ${m.token}`)
        .send({ utr: '999999999999', amount_received: '499' })
        .expect(422);
      expect(await types()).toEqual(['order.utr_submitted']);
    });

    it('provider payment: order.paid once; a repeated confirmation adds nothing', async () => {
      const m = await merchant('live', false);
      const account = await createGatewayAccount(app, m.token, 'razorpay');
      await endpoint(m.merchantId);
      const { order_no } = await newOrder(m.key);
      const evidence: ProviderEvidence = {
        status: 'paid',
        orderNo: order_no,
        amountPaise: 49900n,
        currency: 'INR',
        providerTxnId: 'txn_1',
        utr: '412345678901',
        occurredAt: new Date(),
        raw: {},
      };
      const service = app.get(PaymentEvidenceService);

      expect(await service.apply(account.id, evidence)).toEqual({ outcome: 'paid' });
      expect(await service.apply(account.id, evidence)).toEqual({ outcome: 'already_paid' });
      expect(await types()).toEqual(['order.paid']);
      expect(bodyOf((await outbox())[0]).data.order).toMatchObject({ status: 'paid', verified_by: 'provider' });
    });

    it('late payment (EXPIRED to PAID) emits order.paid; payment after the window or after cancel emits nothing', async () => {
      const m = await merchant('live', false);
      const account = await createGatewayAccount(app, m.token, 'razorpay');
      await endpoint(m.merchantId);
      const late = await newOrder(m.key);
      const cancelled = await newOrder(m.key);
      await backdate(late.order_no, 60 * 60_000);
      await asKey(request(server()).get(`/v1/orders/${late.order_no}`), m.key).expect(200); // expires it: order.expired
      await cancel(m.key, cancelled.order_no).expect(200); // order.cancelled
      expect(await types()).toEqual(['order.expired', 'order.cancelled']);

      const evidence = (orderNo: string, txn: string): ProviderEvidence => ({
        status: 'paid',
        orderNo,
        amountPaise: 49900n,
        currency: 'INR',
        providerTxnId: txn,
        occurredAt: new Date(),
        raw: {},
      });
      const service = app.get(PaymentEvidenceService);
      expect(await service.apply(account.id, evidence(late.order_no, 'txn_late'))).toEqual({ outcome: 'late_paid' });
      expect(await service.apply(account.id, evidence(cancelled.order_no, 'txn_c'))).toEqual({
        outcome: 'paid_after_cancel',
      });
      expect(await types()).toEqual(['order.expired', 'order.cancelled', 'order.paid']);

      const closed = await newOrder(m.key);
      await backdate(closed.order_no, 25 * 60 * 60_000);
      await asKey(request(server()).get(`/v1/orders/${closed.order_no}`), m.key).expect(200);
      expect(await types()).toEqual(['order.expired', 'order.cancelled', 'order.paid', 'order.expired']);
      expect(await service.apply(account.id, evidence(closed.order_no, 'txn_w'))).toEqual({
        outcome: 'rejected',
        reason: 'late_window_closed',
      });
      // The rejected payment (after the 24 h window) adds nothing.
      expect(await types()).toEqual(['order.expired', 'order.cancelled', 'order.paid', 'order.expired']);
    });

    it('sandbox: events go to sandbox endpoints only, never to live ones', async () => {
      const m = await merchant('sandbox');
      const liveEndpoint = await endpoint(m.merchantId, { environment: 'LIVE' });
      const sandboxEndpoint = await endpoint(m.merchantId, { environment: 'SANDBOX' });

      const paid = await newOrder(m.key);
      const expired = await newOrder(m.key);
      const simulate = (orderNo: string, outcome: 'paid' | 'expired') =>
        request(server()).post(`/v1/checkout/${orderNo}/simulate`).send({ outcome });
      await simulate(paid.order_no, 'paid').expect(200);
      await simulate(paid.order_no, 'paid').expect(409); // already paid: no second event
      await simulate(expired.order_no, 'expired').expect(200);

      const rows = await outbox();
      expect(rows.map((r) => r.eventType)).toEqual(['order.paid', 'order.expired']);
      expect(rows.every((r) => r.webhookEndpointId === sandboxEndpoint.id)).toBe(true);
      expect(rows.some((r) => r.webhookEndpointId === liveEndpoint.id)).toBe(false);
      expect(bodyOf(rows[0])).toMatchObject({ environment: 'sandbox', data: { order: { status: 'paid' } } });
    });
  });

  describe('refunds', () => {
    async function paidGatewayOrder() {
      const m = await merchant('live', false);
      await createGatewayAccount(app, m.token, 'razorpay');
      const { order_no } = await newOrder(m.key);
      await prisma.order.update({
        where: { orderNo: order_no },
        data: { status: 'PAID', paidAt: new Date(), verifiedBy: 'PROVIDER', providerTxnId: 'txn_1' },
      });
      return { ...m, orderNo: order_no };
    }
    const refund = (o: { key: Key; orderNo: string }, id: string) =>
      asKey(request(server()).post(`/v1/orders/${o.orderNo}/refunds`), o.key).send({
        amount: '100',
        client_refund_id: id,
      });

    it('created then processed: two events with refund and order data; a replay adds none', async () => {
      const o = await paidGatewayOrder();
      await endpoint(o.merchantId);
      fake.refundAnswer = () => ({ status: 'processed', providerRefundId: 'prf_1', raw: {} });

      const first = await refund(o, 'r1').expect(201);
      await refund(o, 'r1').expect(200); // idempotent replay

      expect(await types()).toEqual(['refund.created', 'refund.processed']);
      const rows = await outbox();
      expect(bodyOf(rows[0])).toMatchObject({
        type: 'refund.created',
        data: {
          refund: { refund_id: first.body.refund_id, status: 'pending', amount: '100.00', client_refund_id: 'r1' },
          order: { order_no: o.orderNo, status: 'paid' },
        },
      });
      expect(bodyOf(rows[1]).data.refund).toMatchObject({ refund_id: first.body.refund_id, status: 'processed' });
      expect(rows[1].orderId).toBeTruthy();
      expect(rows[1].body).not.toContain('prf_1'); // provider ids are not part of the public shape
    });

    it('a refused refund emits refund.failed', async () => {
      const o = await paidGatewayOrder();
      await endpoint(o.merchantId);
      // FakeProvider's default answer is a clear failure, and its lookup agrees.
      await refund(o, 'r2').expect(201);
      expect(await types()).toEqual(['refund.created', 'refund.failed']);
    });
  });

  describe('atomicity', () => {
    it('a rolled-back transaction leaves no event, a committed one does', async () => {
      const m = await merchant();
      await endpoint(m.merchantId);
      const { order_no } = await newOrder(m.key);
      const order = await prisma.order.findUniqueOrThrow({ where: { orderNo: order_no } });

      await expect(
        prisma.$transaction(async (tx) => {
          await tx.order.update({ where: { id: order.id }, data: { status: 'CANCELLED' } });
          expect(await events.record(tx, { type: 'order.cancelled', orderId: order.id })).toBe(1);
          throw new Error('boom');
        }),
      ).rejects.toThrow('boom');
      expect(await outbox()).toHaveLength(0);
      expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('PENDING');

      await prisma.$transaction(async (tx) => {
        await events.record(tx, { type: 'order.cancelled', orderId: order.id });
      });
      expect(await outbox()).toHaveLength(1);
    });

    it('the same event id cannot be written twice for one endpoint', async () => {
      const m = await merchant();
      const ep = await endpoint(m.merchantId);
      const row = { eventId: 'evt_dup', eventType: 'order.paid', webhookEndpointId: ep.id, body: '{}' };
      await prisma.webhookOutbox.create({ data: row });
      await expect(prisma.webhookOutbox.create({ data: row })).rejects.toThrow();
    });
  });
});
