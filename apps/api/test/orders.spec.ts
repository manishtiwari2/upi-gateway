import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { ExpiryService } from '../src/orders/expiry.service';
import { IdempotencyService } from '../src/orders/idempotency.service';
import type { PrismaService } from '../src/prisma/prisma.service';
import { approve, asKey, createAccount, createApp, createKey, resetDatabase, signup } from './helpers';

type Key = { key: string; secret: string };

describe('Orders API', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  beforeAll(async () => ({ app, prisma } = await createApp()));
  afterAll(async () => app.close());
  beforeEach(async () => resetDatabase(prisma));

  const server = () => app.getHttpServer();
  const createOrder = (key: Key, body: Record<string, unknown>, idempotencyKey?: string) => {
    const req = asKey(request(server()).post('/v1/orders'), key);
    if (idempotencyKey) req.set('Idempotency-Key', idempotencyKey);
    return req.send(body);
  };

  /** Approved merchant with a live key and one manual UPI account. */
  async function liveMerchant(accountOverrides: Record<string, unknown> = {}) {
    const owner = await signup(app);
    await approve(prisma, owner.merchantId);
    const key = await createKey(app, owner.token, 'live');
    const account = await createAccount(app, owner.token, accountOverrides);
    return { ...owner, key, account };
  }

  describe('create', () => {
    it('creates a sandbox order without a payment account', async () => {
      const owner = await signup(app);
      const key = await createKey(app, owner.token, 'sandbox');

      const res = await createOrder(key, { amount: '499', client_order_id: 'inv-1' }).expect(201);
      expect(res.body).toMatchObject({
        environment: 'sandbox',
        status: 'pending',
        amount: '499.00',
        currency: 'INR',
        payment_account_id: null,
        upi_intent: null,
      });
      expect(res.body.order_no).toMatch(/^TST[A-Z2-9]{16}$/);
      expect(res.body.payment_url).toBe(`https://pay.test/pay/${res.body.order_no}`);
    });

    it('creates a live order with a UPI intent and stores the amount in paise', async () => {
      const { key, account } = await liveMerchant();
      const res = await createOrder(key, { amount: '1234.50', client_order_id: 'inv-2', note: 'Order 42' }).expect(201);

      expect(res.body.order_no).toMatch(/^ORD/);
      expect(res.body.payment_account_id).toBe(account.id);
      expect(res.body.upi_intent).toBe('upi://pay?pa=shop%40okaxis&pn=Shop&am=1234.50&cu=INR&tn=Order%2042');

      const stored = await prisma.order.findUniqueOrThrow({ where: { orderNo: res.body.order_no } });
      expect(stored.amountPaise).toBe(123450n);
    });

    it('validates the amount: format, minimum and maximum', async () => {
      const owner = await signup(app);
      const key = await createKey(app, owner.token, 'sandbox');
      for (const amount of ['10.999', '0.50', '100000.01', 'abc', 499]) {
        await createOrder(key, { amount, client_order_id: `bad-${String(amount)}`.replace(/\./g, '_') }).expect(400);
      }
      await createOrder(key, { amount: '100000.00', client_order_id: 'max' }).expect(201);
    });

    it('rejects a reused client_order_id with 409', async () => {
      const owner = await signup(app);
      const key = await createKey(app, owner.token, 'sandbox');
      await createOrder(key, { amount: '10', client_order_id: 'dup' }).expect(201);
      await createOrder(key, { amount: '10', client_order_id: 'dup' }).expect(409);
    });

    it('refuses live orders when the merchant has no active payment account', async () => {
      const owner = await signup(app);
      await approve(prisma, owner.merchantId);
      const key = await createKey(app, owner.token, 'live');
      await createOrder(key, { amount: '10', client_order_id: 'x' }).expect(422);
    });

    it('enforces the redirect domain allowlist', async () => {
      const owner = await signup(app);
      const key = await createKey(app, owner.token, 'sandbox');
      const body = { amount: '10', client_order_id: 'r1', redirect_url: 'https://shop.example.com/thanks' };

      await createOrder(key, body).expect(400); // no domains configured yet

      await request(server())
        .patch('/v1/merchant/settings')
        .set('Authorization', `Bearer ${owner.token}`)
        .send({ allowed_redirect_domains: ['example.com'] })
        .expect(200);

      await createOrder(key, body).expect(201); // subdomain of an allowed domain
      await createOrder(key, { ...body, client_order_id: 'r2', redirect_url: 'https://example.com.evil.test/' }).expect(
        400,
      );
      await createOrder(key, { ...body, client_order_id: 'r3', redirect_url: 'http://example.com/' }).expect(400);
    });
  });

  describe('rotation and daily limits', () => {
    it('in default_first mode always uses the default account', async () => {
      const { token, key } = await liveMerchant();
      const second = await createAccount(app, token, { label: 'Second', upi_id: 'second@okhdfc', is_default: true });
      await request(server())
        .patch('/v1/merchant/settings')
        .set('Authorization', `Bearer ${token}`)
        .send({ rotation_mode: 'default_first' })
        .expect(200);

      for (let i = 0; i < 3; i++) {
        const res = await createOrder(key, { amount: '10', client_order_id: `d${i}` }).expect(201);
        expect(res.body.payment_account_id).toBe(second.id);
      }
    });

    it('moves to the next account when one hits its daily limit, then fails when all are full', async () => {
      const { token, key, account } = await liveMerchant({ daily_limit: '1000' });
      await request(server())
        .patch('/v1/merchant/settings')
        .set('Authorization', `Bearer ${token}`)
        .send({ rotation_mode: 'default_first' })
        .expect(200);
      const backup = await createAccount(app, token, { label: 'Backup', upi_id: 'backup@okicici', daily_limit: '500' });

      const first = await createOrder(key, { amount: '800', client_order_id: 'l1' }).expect(201);
      expect(first.body.payment_account_id).toBe(account.id);

      const second = await createOrder(key, { amount: '400', client_order_id: 'l2' }).expect(201);
      expect(second.body.payment_account_id).toBe(backup.id);

      await createOrder(key, { amount: '300', client_order_id: 'l3' }).expect(422);
    });

    it('frees limit when a pending order expires or is cancelled', async () => {
      const { key } = await liveMerchant({ daily_limit: '1000' });
      const order = await createOrder(key, { amount: '1000', client_order_id: 'f1' }).expect(201);
      await createOrder(key, { amount: '1', client_order_id: 'f2' }).expect(422);

      await asKey(request(server()).post(`/v1/orders/${order.body.order_no}/cancel`), key).expect(200);
      await createOrder(key, { amount: '1000', client_order_id: 'f3' }).expect(201);
    });

    it('never lets parallel orders go over the daily limit', async () => {
      const { key } = await liveMerchant({ daily_limit: '1000' });
      const results = await Promise.all(
        Array.from({ length: 5 }, (_, i) => createOrder(key, { amount: '600', client_order_id: `p${i}` })),
      );
      const statuses = results.map((r) => r.status).sort();
      expect(statuses).toEqual([201, 422, 422, 422, 422]);
    });

    it('rejects an explicit payment_account_id that belongs to another merchant', async () => {
      const a = await liveMerchant();
      const b = await liveMerchant();
      await createOrder(a.key, { amount: '10', client_order_id: 'x', payment_account_id: b.account.id }).expect(422);
    });
  });

  describe('idempotency', () => {
    it('replays the same response for the same key and body', async () => {
      const owner = await signup(app);
      const key = await createKey(app, owner.token, 'sandbox');
      const body = { amount: '250', client_order_id: 'idem-1' };

      const first = await createOrder(key, body, 'key-abc').expect(201);
      const second = await createOrder(key, { client_order_id: 'idem-1', amount: '250' }, 'key-abc').expect(201);

      expect(second.headers['idempotent-replayed']).toBe('true');
      expect(second.body.order_no).toBe(first.body.order_no);
      expect(await prisma.order.count()).toBe(1);
    });

    it('rejects the same key with a different body (422)', async () => {
      const owner = await signup(app);
      const key = await createKey(app, owner.token, 'sandbox');
      await createOrder(key, { amount: '250', client_order_id: 'idem-2' }, 'key-xyz').expect(201);
      await createOrder(key, { amount: '999', client_order_id: 'idem-2' }, 'key-xyz').expect(422);
    });

    it('releases the key when the request fails, so a corrected retry works', async () => {
      const owner = await signup(app);
      await approve(prisma, owner.merchantId);
      const key = await createKey(app, owner.token, 'live');
      const body = { amount: '10', client_order_id: 'idem-3' };

      await createOrder(key, body, 'retry-me').expect(422); // no payment account yet
      await createAccount(app, owner.token);
      await createOrder(key, body, 'retry-me').expect(201);
    });

    it('keeps the key when saving the response fails after the order exists', async () => {
      const owner = await signup(app);
      const key = await createKey(app, owner.token, 'sandbox');
      const body = { amount: '10', client_order_id: 'idem-save' };
      const spy = jest.spyOn(app.get(IdempotencyService), 'complete').mockRejectedValueOnce(new Error('db blip'));

      try {
        await createOrder(key, body, 'save-fails').expect(500);
        await createOrder(key, body, 'save-fails').expect(409);
      } finally {
        spy.mockRestore();
      }
      expect(await prisma.order.count()).toBe(1);
      // The key was kept (not released), so it, not client_order_id, blocks the retry.
      const kept = await prisma.idempotencyKey.findFirstOrThrow({ where: { key: 'SANDBOX:save-fails' } });
      expect(kept.responseCode).toBeNull();
    });

    it('creates only one order for parallel requests with the same key', async () => {
      const owner = await signup(app);
      const key = await createKey(app, owner.token, 'sandbox');
      const body = { amount: '10', client_order_id: 'idem-par' };
      const results = await Promise.all(Array.from({ length: 4 }, () => createOrder(key, body, 'same-key')));

      expect(results.every((r) => [201, 409].includes(r.status))).toBe(true);
      expect(await prisma.order.count()).toBe(1);
    });
  });

  describe('read, list, cancel, expire', () => {
    it('finds an order by order_no or client_order_id, but not across merchants or environments', async () => {
      const a = await liveMerchant();
      const b = await liveMerchant();
      const sandboxKey = await createKey(app, a.token, 'sandbox');
      const order = (await createOrder(a.key, { amount: '10', client_order_id: 'mine' }).expect(201)).body;

      await asKey(request(server()).get(`/v1/orders/${order.order_no}`), a.key).expect(200);
      const byClientId = await asKey(request(server()).get('/v1/orders/mine'), a.key).expect(200);
      expect(byClientId.body.order_no).toBe(order.order_no);

      await asKey(request(server()).get(`/v1/orders/${order.order_no}`), b.key).expect(404);
      await asKey(request(server()).get(`/v1/orders/${order.order_no}`), sandboxKey).expect(404);
    });

    it('lists orders newest first with cursor pagination and a status filter', async () => {
      const owner = await signup(app);
      const key = await createKey(app, owner.token, 'sandbox');
      for (let i = 0; i < 5; i++) await createOrder(key, { amount: '10', client_order_id: `o${i}` }).expect(201);
      await asKey(request(server()).post('/v1/orders/o0/cancel'), key).expect(200);

      const page1 = await asKey(request(server()).get('/v1/orders?limit=2'), key).expect(200);
      expect(page1.body.data.map((o: { client_order_id: string }) => o.client_order_id)).toEqual(['o4', 'o3']);

      const page2 = await asKey(
        request(server()).get(`/v1/orders?limit=2&cursor=${page1.body.next_cursor}`),
        key,
      ).expect(200);
      expect(page2.body.data.map((o: { client_order_id: string }) => o.client_order_id)).toEqual(['o2', 'o1']);

      const page3 = await asKey(
        request(server()).get(`/v1/orders?limit=2&cursor=${page2.body.next_cursor}`),
        key,
      ).expect(200);
      expect(page3.body.data).toHaveLength(1);
      expect(page3.body.next_cursor).toBeNull();

      const cancelled = await asKey(request(server()).get('/v1/orders?status=cancelled'), key).expect(200);
      expect(cancelled.body.data).toHaveLength(1);

      await asKey(request(server()).get('/v1/orders?limit=500'), key).expect(400);
    });

    it('cancels only pending orders', async () => {
      const owner = await signup(app);
      const key = await createKey(app, owner.token, 'sandbox');
      await createOrder(key, { amount: '10', client_order_id: 'c1' }).expect(201);

      const res = await asKey(request(server()).post('/v1/orders/c1/cancel'), key).expect(200);
      expect(res.body.status).toBe('cancelled');
      await asKey(request(server()).post('/v1/orders/c1/cancel'), key).expect(409);
    });

    it('expires due orders in the job and lazily on read', async () => {
      const owner = await signup(app);
      const key = await createKey(app, owner.token, 'sandbox');
      await createOrder(key, { amount: '10', client_order_id: 'e1' }).expect(201);
      await createOrder(key, { amount: '10', client_order_id: 'e2' }).expect(201);
      await createOrder(key, { amount: '10', client_order_id: 'fresh' }).expect(201);
      await prisma.order.updateMany({
        where: { clientOrderId: { in: ['e1', 'e2'] } },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });

      // Lazy: reading a due order returns it expired even before the job runs.
      const lazy = await asKey(request(server()).get('/v1/orders/e1'), key).expect(200);
      expect(lazy.body.status).toBe('expired');

      const result = await app.get(ExpiryService).expireDue();
      expect(result.expired).toBe(1); // e2 (e1 was already expired)

      const fresh = await asKey(request(server()).get('/v1/orders/fresh'), key).expect(200);
      expect(fresh.body.status).toBe('pending');
      await asKey(request(server()).post('/v1/orders/e2/cancel'), key).expect(409);
    });
  });
});
