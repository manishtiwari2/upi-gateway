import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { CredentialsCipher } from '../src/common/credentials-cipher.service';
import type { PrismaService } from '../src/prisma/prisma.service';
import { approve, captureOutput, createApp, resetDatabase, signup } from './helpers';

type Owner = Awaited<ReturnType<typeof signup>>;

describe('Webhook endpoint and delivery log API', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let cipher: CredentialsCipher;

  beforeAll(async () => {
    ({ app, prisma } = await createApp());
    cipher = app.get(CredentialsCipher);
  });
  afterAll(async () => app.close());
  beforeEach(async () => resetDatabase(prisma));

  const server = () => app.getHttpServer();
  const as = (owner: Owner) => ({ Authorization: `Bearer ${owner.token}` });
  const URL_A = 'https://hooks.example.com/upi';

  async function merchant() {
    const owner = await signup(app);
    await approve(prisma, owner.merchantId);
    return owner;
  }
  const create = (owner: Owner, body: Record<string, unknown> = {}) =>
    request(server())
      .post('/v1/merchant/webhook-endpoints')
      .set(as(owner))
      .send({ url: URL_A, ...body });

  describe('create / list / get', () => {
    it('creates an endpoint, returns the secret once, and stores it encrypted', async () => {
      const owner = await merchant();
      const res = await create(owner, {
        events: ['order.paid', 'order.paid', 'refund.processed'],
        description: 'Main shop',
      }).expect(201);

      expect(res.body).toMatchObject({
        url: URL_A,
        environment: 'live',
        events: ['order.paid', 'refund.processed'], // duplicates removed
        description: 'Main shop',
        active: true,
        previous_secret_expires_at: null,
      });
      expect(res.body.secret).toMatch(/^whsec_[A-Za-z0-9_-]{43}$/); // 32 random bytes, base64url

      const row = await prisma.webhookEndpoint.findUniqueOrThrow({ where: { id: res.body.id } });
      expect(row.secretEnc).not.toContain(res.body.secret);
      expect(cipher.decrypt<string>(row.secretEnc)).toBe(res.body.secret);

      const list = await request(server()).get('/v1/merchant/webhook-endpoints').set(as(owner)).expect(200);
      const one = await request(server())
        .get(`/v1/merchant/webhook-endpoints/${res.body.id}`)
        .set(as(owner))
        .expect(200);
      for (const body of [list.body.data[0], one.body]) {
        expect(body.id).toBe(res.body.id);
        expect(JSON.stringify(body)).not.toMatch(/whsec_|secretEnc|"secret"/);
      }
      expect(list.body.data).toHaveLength(1);
    });

    it('defaults: live environment, all events', async () => {
      const owner = await merchant();
      const res = await create(owner).expect(201);
      expect(res.body).toMatchObject({ environment: 'live', events: [], description: null });
    });

    it('rejects bad input with 400: URL rules, unknown events, empty body', async () => {
      const owner = await merchant();
      await create(owner, { url: 'http://hooks.example.com/x' }).expect(400);
      await create(owner, { url: 'https://localhost/x' }).expect(400);
      await create(owner, { url: 'https://127.0.0.1/x' }).expect(400);
      await create(owner, { url: 'https://169.254.169.254/latest' }).expect(400);
      await create(owner, { url: 'https://user:pw@hooks.example.com/x' }).expect(400);
      await create(owner, { url: 'https://hooks.example.com:8443/x' }).expect(400);
      await create(owner, { url: 'nonsense' }).expect(400);
      await create(owner, { events: ['order.created'] }).expect(400);
      await create(owner, { events: ['webhook.test'] }).expect(400); // not subscribable
      await create(owner, { environment: 'staging' }).expect(400);
      await request(server()).post('/v1/merchant/webhook-endpoints').set(as(owner)).send({}).expect(400);
      expect(await prisma.webhookEndpoint.count()).toBe(0);
    });

    it('allows at most 5 per environment, even when requests arrive at the same time', async () => {
      const owner = await merchant();
      const results = await Promise.all(Array.from({ length: 7 }, (_, i) => create(owner, { url: `${URL_A}/${i}` })));
      expect(results.filter((r) => r.status === 201)).toHaveLength(5);
      expect(results.filter((r) => r.status === 422)).toHaveLength(2);
      expect(await prisma.webhookEndpoint.count({ where: { environment: 'LIVE' } })).toBe(5);

      // The limit is per environment, and per merchant.
      await create(owner, { environment: 'sandbox' }).expect(201);
      const other = await merchant();
      await create(other).expect(201);
    });

    it('lists by environment and only the caller’s own endpoints', async () => {
      const owner = await merchant();
      const other = await merchant();
      await create(owner).expect(201);
      await create(owner, { environment: 'sandbox' }).expect(201);
      await create(other).expect(201);

      const all = await request(server()).get('/v1/merchant/webhook-endpoints').set(as(owner)).expect(200);
      expect(all.body.data).toHaveLength(2);
      const sandbox = await request(server())
        .get('/v1/merchant/webhook-endpoints?environment=sandbox')
        .set(as(owner))
        .expect(200);
      expect(sandbox.body.data.map((e: { environment: string }) => e.environment)).toEqual(['sandbox']);
    });

    it('needs a login and the OWNER or DEVELOPER role', async () => {
      const owner = await merchant();
      await request(server()).get('/v1/merchant/webhook-endpoints').expect(401);
      await prisma.membership.updateMany({ where: { userId: owner.userId }, data: { role: 'SUPPORT' } });
      await request(server()).get('/v1/merchant/webhook-endpoints').set(as(owner)).expect(403);
      await create(owner).expect(403);
      await prisma.membership.updateMany({ where: { userId: owner.userId }, data: { role: 'DEVELOPER' } });
      await create(owner).expect(201);
    });
  });

  describe('update / delete', () => {
    it('updates fields, audits what changed (host only, never the secret), and validates the new URL', async () => {
      const owner = await merchant();
      const { body: created } = await create(owner).expect(201);
      const url = `/v1/merchant/webhook-endpoints/${created.id}`;

      const res = await request(server())
        .patch(url)
        .set(as(owner))
        .send({
          url: 'https://other.example.org/hook?token=abc',
          events: ['order.expired'],
          active: false,
          description: null,
        })
        .expect(200);
      expect(res.body).toMatchObject({
        url: 'https://other.example.org/hook?token=abc',
        events: ['order.expired'],
        active: false,
        description: null,
      });
      expect(JSON.stringify(res.body)).not.toContain('whsec_');

      await request(server()).patch(url).set(as(owner)).send({ url: 'http://nope.example.com' }).expect(400);
      await request(server()).patch(url).set(as(owner)).send({}).expect(400);
      await request(server())
        .patch(url)
        .set(as(owner))
        .send({ events: ['bogus'] })
        .expect(400);

      const log = await prisma.auditLog.findFirstOrThrow({ where: { action: 'webhook_endpoint.update' } });
      expect(log).toMatchObject({ actorEmail: owner.email, targetType: 'webhook_endpoint', targetId: created.id });
      expect(log.metadata).toMatchObject({ merchantId: owner.merchantId, host: 'other.example.org' });
      expect((log.metadata as { changed: string[] }).changed.sort()).toEqual([
        'active',
        'description',
        'events',
        'url',
      ]);
      expect(JSON.stringify(log.metadata)).not.toContain('token=abc'); // a URL may carry a secret in its query
    });

    it('deletes the endpoint with its events and attempts, and audits it', async () => {
      const owner = await merchant();
      const { body: created } = await create(owner).expect(201);
      const outbox = await prisma.webhookOutbox.create({
        data: { eventId: 'evt_1', eventType: 'order.paid', webhookEndpointId: created.id, body: '{}' },
      });
      await prisma.webhookDelivery.create({ data: { outboxId: outbox.id, attempt: 1, success: false } });

      await request(server()).delete(`/v1/merchant/webhook-endpoints/${created.id}`).set(as(owner)).expect(204);
      await request(server()).get(`/v1/merchant/webhook-endpoints/${created.id}`).set(as(owner)).expect(404);
      expect(await prisma.webhookOutbox.count()).toBe(0);
      expect(await prisma.webhookDelivery.count()).toBe(0);
      const log = await prisma.auditLog.findFirstOrThrow({ where: { action: 'webhook_endpoint.delete' } });
      expect(log.metadata).toMatchObject({ merchantId: owner.merchantId, host: 'hooks.example.com' });
    });

    it('other merchants’ endpoints are 404 for every operation', async () => {
      const owner = await merchant();
      const intruder = await merchant();
      const { body: created } = await create(owner).expect(201);
      const url = `/v1/merchant/webhook-endpoints/${created.id}`;

      await request(server()).get(url).set(as(intruder)).expect(404);
      await request(server()).patch(url).set(as(intruder)).send({ active: false }).expect(404);
      await request(server()).delete(url).set(as(intruder)).expect(404);
      await request(server()).post(`${url}/rotate-secret`).set(as(intruder)).expect(404);
      await request(server()).post(`${url}/test`).set(as(intruder)).expect(404);
      await request(server()).get('/v1/merchant/webhook-endpoints/not-a-uuid').set(as(intruder)).expect(400);

      // Nothing changed.
      const row = await prisma.webhookEndpoint.findUniqueOrThrow({ where: { id: created.id } });
      expect(row.active).toBe(true);
      expect(await prisma.auditLog.count({ where: { action: { startsWith: 'webhook_endpoint.' } } })).toBe(1); // create only
    });
  });

  describe('rotate secret', () => {
    it('returns a new secret once and keeps the old one for 24 hours', async () => {
      const owner = await merchant();
      const { body: created } = await create(owner).expect(201);

      const res = await request(server())
        .post(`/v1/merchant/webhook-endpoints/${created.id}/rotate-secret`)
        .set(as(owner))
        .expect(200);
      expect(res.body.secret).toMatch(/^whsec_/);
      expect(res.body.secret).not.toBe(created.secret);

      const row = await prisma.webhookEndpoint.findUniqueOrThrow({ where: { id: created.id } });
      expect(cipher.decrypt<string>(row.secretEnc)).toBe(res.body.secret);
      expect(cipher.decrypt<string>(row.previousSecretEnc as string)).toBe(created.secret);
      const hours = ((row.previousSecretExpiresAt as Date).getTime() - Date.now()) / 3_600_000;
      expect(hours).toBeGreaterThan(23.9);
      expect(hours).toBeLessThanOrEqual(24);

      const get = await request(server())
        .get(`/v1/merchant/webhook-endpoints/${created.id}`)
        .set(as(owner))
        .expect(200);
      expect(get.body.previous_secret_expires_at).toBeTruthy();
      expect(JSON.stringify(get.body)).not.toMatch(/whsec_|secretEnc|previousSecretEnc/);

      const log = await prisma.auditLog.findFirstOrThrow({ where: { action: 'webhook_endpoint.rotate_secret' } });
      expect(JSON.stringify(log.metadata)).not.toContain(res.body.secret);
    });

    it('rotating twice keeps only the last old secret', async () => {
      const owner = await merchant();
      const { body: created } = await create(owner).expect(201);
      const url = `/v1/merchant/webhook-endpoints/${created.id}/rotate-secret`;
      const second = await request(server()).post(url).set(as(owner)).expect(200);
      const third = await request(server()).post(url).set(as(owner)).expect(200);
      const row = await prisma.webhookEndpoint.findUniqueOrThrow({ where: { id: created.id } });
      expect(cipher.decrypt<string>(row.secretEnc)).toBe(third.body.secret);
      expect(cipher.decrypt<string>(row.previousSecretEnc as string)).toBe(second.body.secret);
    });

    it('parallel rotations keep the secret that was just replaced', async () => {
      const owner = await merchant();
      const { body: created } = await create(owner).expect(201);
      const url = `/v1/merchant/webhook-endpoints/${created.id}/rotate-secret`;
      const [a, b] = await Promise.all([
        request(server()).post(url).set(as(owner)).expect(200),
        request(server()).post(url).set(as(owner)).expect(200),
      ]);
      const row = await prisma.webhookEndpoint.findUniqueOrThrow({ where: { id: created.id } });
      const current = cipher.decrypt<string>(row.secretEnc);
      const previous = cipher.decrypt<string>(row.previousSecretEnc as string);
      // One rotation ran first, so the other kept its secret as the previous one.
      expect([current, previous].sort()).toEqual([a.body.secret, b.body.secret].sort());
    });

    it('never writes a secret to the logs', async () => {
      const owner = await merchant();
      const output = captureOutput();
      let secrets: string[];
      try {
        const created = await create(owner).expect(201);
        const rotated = await request(server())
          .post(`/v1/merchant/webhook-endpoints/${created.body.id}/rotate-secret`)
          .set(as(owner))
          .expect(200);
        await request(server()).get('/v1/merchant/webhook-endpoints').set(as(owner)).expect(200);
        secrets = [created.body.secret, rotated.body.secret];
      } finally {
        output.restore();
      }
      for (const secret of secrets) expect(output.text()).not.toContain(secret);
      expect(output.text()).not.toContain('whsec_');
    });
  });

  describe('test event', () => {
    it('queues a webhook.test for that endpoint only', async () => {
      const owner = await merchant();
      const { body: a } = await create(owner).expect(201);
      await create(owner, { url: `${URL_A}/b` }).expect(201);

      const res = await request(server())
        .post(`/v1/merchant/webhook-endpoints/${a.id}/test`)
        .set(as(owner))
        .expect(202);
      expect(res.body).toMatchObject({ status: 'pending' });
      expect(res.body.event_id).toMatch(/^evt_/);

      const rows = await prisma.webhookOutbox.findMany();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        webhookEndpointId: a.id,
        eventType: 'webhook.test',
        status: 'PENDING',
        orderId: null,
      });
      expect(JSON.parse(rows[0].body)).toMatchObject({
        id: res.body.event_id,
        type: 'webhook.test',
        api_version: '2026-11-01',
        environment: 'live',
      });
    });

    it('is sent even when the endpoint subscribes to other events, and refused when it is off', async () => {
      const owner = await merchant();
      const { body } = await create(owner, { events: ['order.paid'] }).expect(201);
      const url = `/v1/merchant/webhook-endpoints/${body.id}`;
      await request(server()).post(`${url}/test`).set(as(owner)).expect(202);
      await request(server()).patch(url).set(as(owner)).send({ active: false }).expect(200);
      await request(server()).post(`${url}/test`).set(as(owner)).expect(422);
      expect(await prisma.webhookOutbox.count()).toBe(1);
    });
  });

  describe('delivery log', () => {
    async function seed(owner: Owner) {
      const live = (await create(owner).expect(201)).body;
      const sandbox = (await create(owner, { environment: 'sandbox' }).expect(201)).body;
      const order = await prisma.order.create({
        data: {
          orderNo: 'ORDLOGTEST000000001',
          merchantId: owner.merchantId,
          environment: 'LIVE',
          clientOrderId: 'log-1',
          amountPaise: 49_900n,
          expiresAt: new Date(Date.now() + 3_600_000),
        },
      });
      const row = (
        endpointId: string,
        eventId: string,
        type: string,
        status: 'PENDING' | 'DELIVERED' | 'FAILED',
        extra: Record<string, unknown> = {},
      ) =>
        prisma.webhookOutbox.create({
          data: {
            eventId,
            eventType: type,
            webhookEndpointId: endpointId,
            body: JSON.stringify({ id: eventId, type }),
            status,
            ...extra,
          },
        });
      const failed = await row(live.id, 'evt_f', 'order.paid', 'FAILED', {
        orderId: order.id,
        attempts: 8,
        lastError: 'http_500',
      });
      const delivered = await row(live.id, 'evt_d', 'order.expired', 'DELIVERED', {
        attempts: 1,
        deliveredAt: new Date(),
      });
      const pending = await row(sandbox.id, 'evt_p', 'order.cancelled', 'PENDING');
      await prisma.webhookDelivery.createMany({
        data: [
          {
            outboxId: failed.id,
            attempt: 1,
            success: false,
            responseCode: 500,
            responseBody: 'oops',
            errorLabel: 'http_500',
            durationMs: 120,
          },
          { outboxId: failed.id, attempt: 2, success: false, errorLabel: 'timeout', durationMs: 10_000 },
        ],
      });
      return { live, sandbox, order, failed, delivered, pending };
    }

    it('lists events with filters and pages through them', async () => {
      const owner = await merchant();
      const { live, order, failed } = await seed(owner);
      const list = (query = '') =>
        request(server()).get(`/v1/merchant/webhook-events${query}`).set(as(owner)).expect(200);

      const all = await list();
      expect(all.body.data).toHaveLength(3);
      expect(all.body.next_cursor).toBeNull();
      const item = all.body.data.find((e: { id: string }) => e.id === failed.id);
      expect(item).toMatchObject({
        event_id: 'evt_f',
        type: 'order.paid',
        endpoint_id: live.id,
        environment: 'live',
        order_no: order.orderNo,
        status: 'failed',
        attempts: 8,
        last_error: 'http_500',
        next_attempt_at: null,
      });
      expect(item).not.toHaveProperty('body');

      expect((await list(`?endpoint=${live.id}`)).body.data).toHaveLength(2);
      expect((await list('?type=order.expired')).body.data.map((e: { event_id: string }) => e.event_id)).toEqual([
        'evt_d',
      ]);
      expect((await list('?status=pending')).body.data.map((e: { event_id: string }) => e.event_id)).toEqual(['evt_p']);
      expect((await list('?status=failed')).body.data).toHaveLength(1);
      expect((await list(`?order=${order.orderNo}`)).body.data.map((e: { event_id: string }) => e.event_id)).toEqual([
        'evt_f',
      ]);
      expect((await list('?environment=sandbox')).body.data.map((e: { event_id: string }) => e.event_id)).toEqual([
        'evt_p',
      ]);
      expect((await list('?order=ORDDOESNOTEXIST')).body.data).toEqual([]);

      const first = await list('?limit=2');
      expect(first.body.data).toHaveLength(2);
      expect(first.body.next_cursor).toBeTruthy();
      const second = await list(`?limit=2&cursor=${first.body.next_cursor}`);
      expect(second.body.data).toHaveLength(1);
      expect(second.body.next_cursor).toBeNull();
      const seen = [...first.body.data, ...second.body.data].map((e: { id: string }) => e.id);
      expect(new Set(seen).size).toBe(3);

      await request(server()).get('/v1/merchant/webhook-events?status=weird').set(as(owner)).expect(400);
      await request(server()).get('/v1/merchant/webhook-events?type=order.created').set(as(owner)).expect(400);
      await request(server()).get('/v1/merchant/webhook-events?limit=500').set(as(owner)).expect(400);
    });

    it('shows one event with its payload and every attempt', async () => {
      const owner = await merchant();
      const { failed } = await seed(owner);
      const res = await request(server()).get(`/v1/merchant/webhook-events/${failed.id}`).set(as(owner)).expect(200);
      expect(res.body.payload).toEqual({ id: 'evt_f', type: 'order.paid' });
      expect(res.body.deliveries).toEqual([
        expect.objectContaining({
          attempt: 1,
          success: false,
          response_code: 500,
          response_body: 'oops',
          error: 'http_500',
          duration_ms: 120,
        }),
        expect.objectContaining({
          attempt: 2,
          success: false,
          response_code: null,
          error: 'timeout',
          duration_ms: 10_000,
        }),
      ]);
    });

    it('never shows another merchant’s events', async () => {
      const owner = await merchant();
      const intruder = await merchant();
      const { failed } = await seed(owner);
      const asIntruder = as(intruder);

      const list = await request(server()).get('/v1/merchant/webhook-events').set(asIntruder).expect(200);
      expect(list.body.data).toEqual([]);
      await request(server()).get(`/v1/merchant/webhook-events/${failed.id}`).set(asIntruder).expect(404);
      await request(server()).post(`/v1/merchant/webhook-events/${failed.id}/resend`).set(asIntruder).expect(404);
      // A cursor from someone else's list is not accepted.
      await request(server()).get(`/v1/merchant/webhook-events?cursor=${failed.id}`).set(asIntruder).expect(400);
      expect((await prisma.webhookOutbox.findUniqueOrThrow({ where: { id: failed.id } })).status).toBe('FAILED');
    });

    it('resends a FAILED or DELIVERED event: back to pending, attempts kept, audited', async () => {
      const owner = await merchant();
      const { failed, delivered } = await seed(owner);

      const res = await request(server())
        .post(`/v1/merchant/webhook-events/${failed.id}/resend`)
        .set(as(owner))
        .expect(200);
      expect(res.body).toMatchObject({ status: 'pending', attempts: 8, event_id: 'evt_f' });
      expect(res.body.deliveries).toHaveLength(2); // history is kept; the next attempt will be number 9
      const row = await prisma.webhookOutbox.findUniqueOrThrow({ where: { id: failed.id } });
      expect(row).toMatchObject({ status: 'PENDING', attempts: 8, lockedUntil: null });
      expect(row.nextAttemptAt.getTime()).toBeLessThanOrEqual(Date.now());
      expect(row.body).toBe(JSON.stringify({ id: 'evt_f', type: 'order.paid' })); // same body, same bytes

      await request(server()).post(`/v1/merchant/webhook-events/${delivered.id}/resend`).set(as(owner)).expect(200);

      const logs = await prisma.auditLog.findMany({
        where: { action: 'webhook_event.resend' },
        orderBy: { createdAt: 'asc' },
      });
      expect(logs).toHaveLength(2);
      expect(logs[0]).toMatchObject({ actorEmail: owner.email, targetId: failed.id });
      expect(logs[0].metadata).toMatchObject({
        merchantId: owner.merchantId,
        eventId: 'evt_f',
        previousStatus: 'FAILED',
      });
    });

    it('refuses to resend an event that is still pending, or whose endpoint is off', async () => {
      const owner = await merchant();
      const { failed, pending, live } = await seed(owner);
      await request(server()).post(`/v1/merchant/webhook-events/${pending.id}/resend`).set(as(owner)).expect(409);
      await request(server())
        .patch(`/v1/merchant/webhook-endpoints/${live.id}`)
        .set(as(owner))
        .send({ active: false })
        .expect(200);
      await request(server()).post(`/v1/merchant/webhook-events/${failed.id}/resend`).set(as(owner)).expect(422);
      expect((await prisma.webhookOutbox.findUniqueOrThrow({ where: { id: failed.id } })).status).toBe('FAILED');
      expect(await prisma.auditLog.count({ where: { action: 'webhook_event.resend' } })).toBe(0);
    });

    it('two resends at the same time: one wins, the other is a conflict', async () => {
      const owner = await merchant();
      const { failed } = await seed(owner);
      const results = await Promise.all([
        request(server()).post(`/v1/merchant/webhook-events/${failed.id}/resend`).set(as(owner)),
        request(server()).post(`/v1/merchant/webhook-events/${failed.id}/resend`).set(as(owner)),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(await prisma.auditLog.count({ where: { action: 'webhook_event.resend' } })).toBe(1);
    });

    it('a test event of a sandbox endpoint shows up in the sandbox log', async () => {
      const owner = await merchant();
      const sandbox = (await create(owner, { environment: 'sandbox' }).expect(201)).body;
      await request(server()).post(`/v1/merchant/webhook-endpoints/${sandbox.id}/test`).set(as(owner)).expect(202);
      const res = await request(server())
        .get('/v1/merchant/webhook-events?environment=sandbox')
        .set(as(owner))
        .expect(200);
      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0]).toMatchObject({ type: 'webhook.test', environment: 'sandbox', order_no: null });
    });
  });
});
