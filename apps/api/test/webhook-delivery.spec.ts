import type { INestApplication } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { verifyWebhookSignature } from '@upi/shared/dist/webhook-signature';
import IORedis from 'ioredis';
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { CredentialsCipher } from '../src/common/credentials-cipher.service';
import type { PrismaService } from '../src/prisma/prisma.service';
import { Clock, DEFAULT_RETRY_SCHEDULE_SECONDS, DeliveryConfig } from '../src/webhooks/delivery/delivery-config';
import { WebhookDeliveryService } from '../src/webhooks/delivery/webhook-delivery.service';
import { WebhookRelayService } from '../src/webhooks/delivery/webhook-relay.service';
import { WebhookResolver, WebhookSender } from '../src/webhooks/delivery/webhook-sender';
import { WebhookWorkerRuntime } from '../src/webhooks/delivery/webhook-worker.runtime';
import { WorkerModule } from '../src/worker.module';
import { approve, asKey, createApp, createKey, resetDatabase, signup } from './helpers';

class FakeClock extends Clock {
  constructor(public ms: number) {
    super();
  }
  now() {
    return new Date(this.ms);
  }
  advance(ms: number) {
    this.ms += ms;
  }
}

interface Hit {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  body: string;
}

/** A local HTTP server standing in for a merchant's endpoint. */
class Receiver {
  hits: Hit[] = [];
  handler: (req: IncomingMessage, res: ServerResponse, hit: Hit) => void = (_req, res) => res.writeHead(200).end('ok');
  private server!: Server;
  port = 0;

  async start() {
    this.server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const hit = {
          method: req.method ?? '',
          path: req.url ?? '',
          headers: req.headers,
          body: Buffer.concat(chunks).toString(),
        };
        this.hits.push(hit);
        this.handler(req, res, hit);
      });
    });
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.port = (this.server.address() as AddressInfo).port;
  }
  async stop() {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
  url(path = '/hook') {
    return `http://127.0.0.1:${this.port}${path}`;
  }
}

async function waitFor<T>(
  check: () => T | false | null | undefined | Promise<T | false | null | undefined>,
  ms = 20_000,
): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error('waitFor timed out');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

const SECRET = 'whsec_test_secret_current';
const OLD_SECRET = 'whsec_test_secret_previous';
const ENV_KEYS = [
  'WEBHOOK_ALLOW_INSECURE',
  'WEBHOOK_TIMEOUT_MS',
  'WEBHOOK_RELAY_INTERVAL_MS',
  'WEBHOOK_QUEUE_NAME',
  'WEBHOOK_WORKER_CONCURRENCY',
];

describe('Webhook delivery: relay, queue, worker, signing, SSRF', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let cipher: CredentialsCipher;
  const receiver = new Receiver();
  const modules: TestingModule[] = [];
  let clock: FakeClock;
  let merchantId: string;

  beforeAll(async () => {
    process.env.WEBHOOK_ALLOW_INSECURE = 'true'; // local receiver on 127.0.0.1; ignored in production
    process.env.WEBHOOK_TIMEOUT_MS = '600';
    process.env.WEBHOOK_RELAY_INTERVAL_MS = '40';
    process.env.WEBHOOK_WORKER_CONCURRENCY = '5';
    process.env.WEBHOOK_QUEUE_NAME = `wh-test-${Math.random().toString(36).slice(2)}`;
    ({ app, prisma } = await createApp());
    cipher = app.get(CredentialsCipher);
    await receiver.start();
  });
  afterAll(async () => {
    await receiver.stop();
    await app.close();
    for (const key of ENV_KEYS) delete process.env[key];
  });
  beforeEach(async () => {
    await resetDatabase(prisma);
    receiver.hits = [];
    receiver.handler = (_req, res) => res.writeHead(200).end('ok');
    clock = new FakeClock(Date.now() + 120_000); // ahead of the database's own "now" for new rows
    merchantId = (await signup(app)).merchantId;
  });
  afterEach(async () => {
    // Stop each worker, then close its module so Prisma, Redis and timers are released. (Closing in the same
    // loop matters: an earlier version emptied the list first and never closed anything, so Jest never exited.)
    for (const mod of modules.splice(0)) {
      await mod
        .get(WebhookWorkerRuntime)
        .stop()
        .catch(() => undefined);
      await mod.close();
    }
  });

  /** A worker process (relay + queue worker) with the fake clock. */
  async function boot(start = true) {
    const mod = await Test.createTestingModule({ imports: [WorkerModule] })
      .overrideProvider(Clock)
      .useValue(clock)
      .compile();
    await mod.init();
    modules.push(mod);
    if (start) await mod.get(WebhookWorkerRuntime).start();
    return mod;
  }

  const endpoint = (overrides: Record<string, unknown> = {}) =>
    prisma.webhookEndpoint.create({
      data: {
        merchantId,
        environment: 'LIVE',
        url: receiver.url(),
        secretEnc: cipher.encrypt(SECRET),
        ...overrides,
      },
    });
  let seq = 0;
  const event = (endpointId: string, type = 'order.paid') => {
    seq += 1;
    const eventId = `evt_test_${seq}_${Math.random().toString(36).slice(2)}`;
    return prisma.webhookOutbox.create({
      data: {
        eventId,
        eventType: type,
        webhookEndpointId: endpointId,
        body: JSON.stringify({ id: eventId, type, data: { n: seq } }),
      },
    });
  };
  const rowOf = (id: string) => prisma.webhookOutbox.findUniqueOrThrow({ where: { id } });
  const deliveriesOf = (id: string) =>
    prisma.webhookDelivery.findMany({ where: { outboxId: id }, orderBy: { attempt: 'asc' } });
  const sigCount = (hit: Hit) => (String(hit.headers['webhook-signature']).match(/v1=/g) ?? []).length;

  describe('delivery and signing', () => {
    it('delivers on 2xx with the documented headers and a valid signature', async () => {
      const ep = await endpoint();
      const row = await event(ep.id);
      await boot();

      const done = await waitFor(async () => (await rowOf(row.id)).status === 'DELIVERED' && (await rowOf(row.id)));
      expect(done).toMatchObject({ attempts: 1, lastError: null, lockedUntil: null });
      expect(done.deliveredAt).not.toBeNull();

      expect(receiver.hits).toHaveLength(1);
      const hit = receiver.hits[0];
      expect(hit.method).toBe('POST');
      expect(hit.body).toBe(row.body);
      expect(hit.headers).toMatchObject({
        'content-type': 'application/json',
        'webhook-id': row.eventId,
        'webhook-event': 'order.paid',
        'webhook-timestamp': String(Math.floor(clock.ms / 1000)),
      });
      expect(hit.headers['webhook-signature']).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);
      const nowSec = Math.floor(clock.ms / 1000);
      expect(verifyWebhookSignature(hit.body, hit.headers, [SECRET], 300, nowSec)).toBe(true);
      expect(verifyWebhookSignature(hit.body, hit.headers, ['whsec_wrong'], 300, nowSec)).toBe(false);
      expect(verifyWebhookSignature(`${hit.body} `, hit.headers, [SECRET], 300, nowSec)).toBe(false);

      const [attempt] = await deliveriesOf(row.id);
      expect(attempt).toMatchObject({
        attempt: 1,
        success: true,
        responseCode: 200,
        responseBody: 'ok',
        errorLabel: null,
      });
      expect(attempt.durationMs).toBeGreaterThanOrEqual(0);
    });

    it('stores at most 2 KB of the answer', async () => {
      receiver.handler = (_req, res) => res.writeHead(200).end('x'.repeat(10_000));
      const row = await event((await endpoint()).id);
      await boot();
      await waitFor(async () => (await rowOf(row.id)).status === 'DELIVERED');
      const [attempt] = await deliveriesOf(row.id);
      expect(attempt.responseBody?.length).toBe(2048);
    });

    it('follows the retry schedule, resends identical bytes with a fresh signature, and ends FAILED after 8 attempts', async () => {
      receiver.handler = (_req, res) => res.writeHead(500).end('boom');
      const row = await event((await endpoint()).id);
      await boot();

      for (let n = 1; n <= DEFAULT_RETRY_SCHEDULE_SECONDS.length; n++) {
        const after = await waitFor(async () => {
          const r = await rowOf(row.id);
          return r.attempts === n && r.lockedUntil === null && r;
        });
        expect(after.status).toBe('PENDING');
        expect(after.lastError).toBe('http_500');
        const wait = DEFAULT_RETRY_SCHEDULE_SECONDS[n - 1] * 1000;
        expect(after.nextAttemptAt.getTime()).toBe(clock.ms + wait); // exactly the scheduled wait after this attempt
        clock.advance(wait - 1);
        await new Promise((resolve) => setTimeout(resolve, 200));
        expect((await rowOf(row.id)).attempts).toBe(n); // not due one millisecond early
        clock.advance(1);
      }
      const final = await waitFor(async () => (await rowOf(row.id)).status === 'FAILED' && (await rowOf(row.id)));
      expect(final).toMatchObject({ attempts: 8, lockedUntil: null, lastError: 'http_500' });

      expect(receiver.hits).toHaveLength(8);
      expect(new Set(receiver.hits.map((h) => h.body))).toEqual(new Set([row.body])); // identical bytes every time
      const stamps = receiver.hits.map((h) => Number(h.headers['webhook-timestamp']));
      expect(new Set(stamps).size).toBe(8); // fresh timestamp each attempt
      expect(new Set(receiver.hits.map((h) => h.headers['webhook-signature'])).size).toBe(8);
      for (const hit of receiver.hits) {
        const ts = Number(hit.headers['webhook-timestamp']);
        expect(verifyWebhookSignature(hit.body, hit.headers, [SECRET], 5, ts)).toBe(true);
      }
      const deliveries = await deliveriesOf(row.id);
      expect(deliveries.map((d) => d.attempt)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
      expect(deliveries.every((d) => !d.success && d.responseCode === 500 && d.errorLabel === 'http_500')).toBe(true);
    }, 60_000);

    it('a timeout and a refused connection are failed attempts with their own labels', async () => {
      receiver.handler = () => undefined; // never answers
      const slow = await event((await endpoint()).id);
      const closed = await event((await endpoint({ url: 'http://127.0.0.1:1/hook' })).id);
      await boot();

      const slowRow = await waitFor(async () => {
        const r = await rowOf(slow.id);
        return r.attempts === 1 && r;
      });
      const closedRow = await waitFor(async () => {
        const r = await rowOf(closed.id);
        return r.attempts === 1 && r;
      });
      expect(slowRow.lastError).toBe('timeout');
      expect(closedRow.lastError).toBe('connection_refused');
      expect(slowRow.nextAttemptAt.getTime()).toBe(clock.ms + 60_000);
      expect((await deliveriesOf(slow.id))[0]).toMatchObject({
        success: false,
        responseCode: null,
        errorLabel: 'timeout',
      });
      expect((await deliveriesOf(closed.id))[0]).toMatchObject({ success: false, errorLabel: 'connection_refused' });
    });

    it('an endpoint turned off after the event was written is not called', async () => {
      const ep = await endpoint({ active: false });
      const row = await event(ep.id);
      await boot();
      const done = await waitFor(async () => (await rowOf(row.id)).status === 'FAILED' && (await rowOf(row.id)));
      expect(done).toMatchObject({ lastError: 'endpoint_inactive', attempts: 0, lockedUntil: null });
      expect(receiver.hits).toHaveLength(0);
      expect(await deliveriesOf(row.id)).toHaveLength(0);
    });
  });

  describe('secret rotation', () => {
    it('sends two signatures during the overlap and only the new one after it', async () => {
      const ep = await endpoint({
        previousSecretEnc: cipher.encrypt(OLD_SECRET),
        previousSecretExpiresAt: new Date(clock.ms + 3_600_000),
      });
      const first = await event(ep.id);
      await boot();
      await waitFor(async () => (await rowOf(first.id)).status === 'DELIVERED');

      const during = receiver.hits[0];
      expect(sigCount(during)).toBe(2);
      const t1 = Math.floor(clock.ms / 1000);
      expect(verifyWebhookSignature(during.body, during.headers, [SECRET], 300, t1)).toBe(true);
      expect(verifyWebhookSignature(during.body, during.headers, [OLD_SECRET], 300, t1)).toBe(true);

      clock.advance(2 * 3_600_000); // past the overlap
      const second = await event(ep.id);
      await waitFor(async () => (await rowOf(second.id)).status === 'DELIVERED');
      const after = receiver.hits[1];
      const t2 = Math.floor(clock.ms / 1000);
      expect(sigCount(after)).toBe(1);
      expect(verifyWebhookSignature(after.body, after.headers, [SECRET], 300, t2)).toBe(true);
      expect(verifyWebhookSignature(after.body, after.headers, [OLD_SECRET], 300, t2)).toBe(false);
    });
  });

  describe('relay, leases and Redis', () => {
    it('two workers and two relays at once: every attempt is sent and recorded exactly once', async () => {
      const ep = await endpoint();
      const rows = [];
      for (let i = 0; i < 40; i++) rows.push(await event(ep.id));
      await boot();
      await boot();

      await waitFor(async () => (await prisma.webhookOutbox.count({ where: { status: 'DELIVERED' } })) === 40);
      expect(receiver.hits).toHaveLength(40);
      expect(new Set(receiver.hits.map((h) => h.headers['webhook-id'])).size).toBe(40);
      const all = await prisma.webhookOutbox.findMany();
      expect(all.every((r) => r.attempts === 1 && r.lockedUntil === null)).toBe(true);
      expect(await prisma.webhookDelivery.count()).toBe(40);
    }, 60_000);

    it('two jobs for the same claim: only one worker sends', async () => {
      const mod = await boot(false);
      const row = await event((await endpoint()).id);
      const lease = new Date(clock.ms + 60_000);
      await prisma.webhookOutbox.update({ where: { id: row.id }, data: { lockedUntil: lease } });
      const delivery = mod.get(WebhookDeliveryService);
      const job = { outboxId: row.id, lease: lease.toISOString() };

      const outcomes = await Promise.all([delivery.deliver(job), delivery.deliver(job)]);
      expect(outcomes.sort()).toEqual(['delivered', 'skipped']);
      expect(receiver.hits).toHaveLength(1);
      expect(await deliveriesOf(row.id)).toHaveLength(1);
      expect(await delivery.deliver(job)).toBe('skipped'); // and a late duplicate does nothing
    });

    it('Redis wiped after the relay queued rows: the rows are queued again once their lease runs out, nothing is lost', async () => {
      const ep = await endpoint();
      const rows = [];
      for (let i = 0; i < 10; i++) rows.push(await event(ep.id));
      const mod = await boot(false);
      expect(await mod.get(WebhookRelayService).relayOnce()).toBe(10); // queued, no worker running

      const redis = new IORedis(process.env.REDIS_URL as string);
      await redis.flushall(); // every job is gone
      await redis.quit();

      expect((await prisma.webhookOutbox.findMany()).every((r) => r.lockedUntil !== null)).toBe(true);
      expect(await mod.get(WebhookRelayService).relayOnce()).toBe(0); // leased: not queued twice
      clock.advance(61_000); // the lease runs out
      await mod.get(WebhookWorkerRuntime).start();

      await waitFor(async () => (await prisma.webhookOutbox.count({ where: { status: 'DELIVERED' } })) === 10);
      expect(receiver.hits).toHaveLength(10);
      expect(new Set(receiver.hits.map((h) => h.headers['webhook-id'])).size).toBe(10);
      expect(await prisma.webhookDelivery.count()).toBe(10);
    }, 60_000);

    it('Redis wiped while the worker is running: everything still arrives, each attempt recorded once', async () => {
      receiver.handler = (_req, res) => setTimeout(() => res.writeHead(200).end('ok'), 60);
      const ep = await endpoint();
      for (let i = 0; i < 30; i++) await event(ep.id);
      await boot();
      await waitFor(() => receiver.hits.length >= 3);

      const redis = new IORedis(process.env.REDIS_URL as string);
      await redis.flushall();
      await redis.quit();
      await new Promise((resolve) => setTimeout(resolve, 100));
      clock.advance(61_000); // leases of rows that lost their job run out
      await waitFor(async () => (await prisma.webhookOutbox.count({ where: { status: 'DELIVERED' } })) === 30, 40_000);

      const ids = receiver.hits.map((h) => String(h.headers['webhook-id']));
      expect(new Set(ids).size).toBe(30); // none lost; a duplicate would only be allowed as at-least-once
      expect(await prisma.webhookDelivery.count()).toBe(30); // one recorded attempt per event
    }, 90_000);

    it('start() refuses to run without a Redis URL', () => {
      const cfg = { get: (key: string) => ({ NODE_ENV: 'test' })[key] } as unknown as ConfigService;
      expect(() => new DeliveryConfig(cfg).requireRedisUrl()).toThrow('REDIS_URL is required');
      const bad = { get: (key: string) => ({ REDIS_URL: 'http://nope' })[key] } as unknown as ConfigService;
      expect(() => new DeliveryConfig(bad).requireRedisUrl()).toThrow('redis://');
    });
  });

  describe('SSRF guard at send time', () => {
    const headers = { 'content-type': 'application/json' };
    function sender(
      env: Record<string, string>,
      resolve: WebhookResolver['resolve'] = () => Promise.reject(new Error('no DNS')),
    ) {
      const cfg = { get: (key: string) => env[key] } as unknown as ConfigService;
      return new WebhookSender(cfg, new DeliveryConfig(cfg), { resolve });
    }
    const production = { NODE_ENV: 'production', WEBHOOK_ALLOW_INSECURE: 'true' }; // the flag must be ignored here

    it.each([
      'https://localhost/hook',
      'https://127.0.0.1/hook',
      'https://10.1.2.3/hook',
      'https://192.168.0.10/hook',
      'https://169.254.169.254/latest/meta-data',
      'https://[::1]/hook',
      'https://[::ffff:127.0.0.1]/hook',
      'https://user:pw@hooks.example.com/hook',
      'http://hooks.example.com/hook',
      'https://hooks.example.com:8443/hook',
    ])('refuses %s without making a request', async (url) => {
      const result = await sender(production).send({ url, body: '{}', headers });
      expect(result).toMatchObject({ success: false, statusCode: null, errorLabel: 'blocked_url' });
    });

    it('refuses the local receiver in production even with the insecure flag set, and sends nothing', async () => {
      const result = await sender(production).send({ url: receiver.url(), body: '{}', headers });
      expect(result).toMatchObject({ success: false, errorLabel: 'blocked_url' });
      expect(receiver.hits).toHaveLength(0);
    });

    it('refuses a host name that resolves to a private address, or to a mix that includes one', async () => {
      const toPrivate = sender({ NODE_ENV: 'test' }, () => Promise.resolve([{ address: '10.0.0.7', family: 4 }]));
      expect(await toPrivate.send({ url: 'https://rebind.example.com/hook', body: '{}', headers })).toMatchObject({
        success: false,
        errorLabel: 'blocked_address',
      });
      const mixed = sender({ NODE_ENV: 'test' }, () =>
        Promise.resolve([
          { address: '93.184.216.34', family: 4 },
          { address: '169.254.169.254', family: 4 },
        ]),
      );
      expect(await mixed.send({ url: 'https://mixed.example.com/hook', body: '{}', headers })).toMatchObject({
        errorLabel: 'blocked_address',
      });
      const mapped = sender({ NODE_ENV: 'test' }, () => Promise.resolve([{ address: '::ffff:127.0.0.1', family: 6 }]));
      expect(await mapped.send({ url: 'https://mapped.example.com/hook', body: '{}', headers })).toMatchObject({
        errorLabel: 'blocked_address',
      });
      expect(receiver.hits).toHaveLength(0);
    });

    it('a DNS failure is a failed attempt, not a crash', async () => {
      const result = await sender({ NODE_ENV: 'test' }).send({
        url: 'https://gone.example.com/hook',
        body: '{}',
        headers,
      });
      expect(result).toMatchObject({ success: false, statusCode: null });
      expect(result.errorLabel).toBeTruthy();
    });

    it('connects only to the vetted address: the resolver answer is what is dialled, whatever the name says', async () => {
      // "hooks.example.com" does not exist; the vetted address 127.0.0.1 (allowed by the dev flag) is the only way in.
      const pinned = sender({ NODE_ENV: 'test', WEBHOOK_ALLOW_INSECURE: 'true' }, () =>
        Promise.resolve([{ address: '127.0.0.1', family: 4 }]),
      );
      const result = await pinned.send({
        url: `http://hooks.example.com:${receiver.port}/pinned`,
        body: '{"a":1}',
        headers,
      });
      expect(result).toMatchObject({ success: true, statusCode: 200 });
      expect(receiver.hits).toHaveLength(1);
      expect(receiver.hits[0].headers.host).toBe(`hooks.example.com:${receiver.port}`);
    });

    it('does not follow redirects', async () => {
      receiver.handler = (req, res) => {
        if (req.url === '/redir') res.writeHead(302, { location: receiver.url('/landing') }).end();
        else res.writeHead(200).end('landed');
      };
      const dev = sender({ NODE_ENV: 'test', WEBHOOK_ALLOW_INSECURE: 'true' });
      const result = await dev.send({ url: receiver.url('/redir'), body: '{}', headers });
      expect(result).toMatchObject({ success: false, statusCode: 302, errorLabel: 'http_302' });
      expect(receiver.hits.map((h) => h.path)).toEqual(['/redir']);
    });

    it('the dev flag still refuses private and metadata addresses', async () => {
      const dev = sender({ NODE_ENV: 'test', WEBHOOK_ALLOW_INSECURE: 'true' });
      for (const url of ['http://10.0.0.5/hook', 'http://169.254.169.254/latest', 'http://192.168.1.1/hook']) {
        expect((await dev.send({ url, body: '{}', headers })).errorLabel).toBe('blocked_url');
      }
    });
  });

  describe('end to end through the API', () => {
    async function owner() {
      const o = await signup(app);
      await approve(prisma, o.merchantId);
      return o;
    }
    const as = (o: { token: string }) => ({ Authorization: `Bearer ${o.token}` });

    it('test event, sandbox payment and resend all reach the receiver with valid signatures', async () => {
      const o = await owner();
      const created = await request(app.getHttpServer())
        .post('/v1/merchant/webhook-endpoints')
        .set(as(o))
        .send({ url: receiver.url('/e2e'), environment: 'sandbox' })
        .expect(201);
      const secret = created.body.secret as string;
      await boot();

      await request(app.getHttpServer())
        .post(`/v1/merchant/webhook-endpoints/${created.body.id}/test`)
        .set(as(o))
        .expect(202);
      await waitFor(() => receiver.hits.length === 1);
      expect(JSON.parse(receiver.hits[0].body)).toMatchObject({ type: 'webhook.test', environment: 'sandbox' });

      const key = await createKey(app, o.token, 'sandbox');
      const order = await asKey(request(app.getHttpServer()).post('/v1/orders'), key)
        .send({ amount: '499', client_order_id: 'e2e-1' })
        .expect(201);
      await request(app.getHttpServer())
        .post(`/v1/checkout/${order.body.order_no}/simulate`)
        .send({ outcome: 'paid' })
        .expect(200);
      await waitFor(() => receiver.hits.length === 2);
      const paid = receiver.hits[1];
      expect(JSON.parse(paid.body)).toMatchObject({
        type: 'order.paid',
        environment: 'sandbox',
        data: { order: { order_no: order.body.order_no, status: 'paid', amount: '499.00' } },
      });
      for (const hit of receiver.hits) {
        expect(verifyWebhookSignature(hit.body, hit.headers, [secret], 300, Math.floor(clock.ms / 1000))).toBe(true);
      }

      // Resend a delivered event: the same event id and bytes arrive again, attempt 2.
      const events = await request(app.getHttpServer())
        .get('/v1/merchant/webhook-events?type=order.paid')
        .set(as(o))
        .expect(200);
      const id = events.body.data[0].id as string;
      await request(app.getHttpServer()).post(`/v1/merchant/webhook-events/${id}/resend`).set(as(o)).expect(200);
      await waitFor(() => receiver.hits.length === 3);
      expect(receiver.hits[2].body).toBe(paid.body);
      expect(receiver.hits[2].headers['webhook-id']).toBe(paid.headers['webhook-id']);
      const detail = await waitFor(async () => {
        const d = await request(app.getHttpServer()).get(`/v1/merchant/webhook-events/${id}`).set(as(o));
        return d.body.status === 'delivered' && d.body.attempts === 2 && d.body;
      });
      expect(detail.deliveries.map((d: { attempt: number }) => d.attempt)).toEqual([1, 2]);
    }, 60_000);
  });
});
