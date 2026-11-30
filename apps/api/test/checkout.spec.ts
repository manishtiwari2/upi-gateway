import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { ExpiryService } from '../src/orders/expiry.service';
import type { PrismaService } from '../src/prisma/prisma.service';
import {
  approve,
  asKey,
  createAccount,
  createApp,
  createKey,
  duringMerchantSuspension,
  resetDatabase,
  signup,
} from './helpers';

type Key = { key: string; secret: string };

describe('Checkout page API and manual UTR review', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  beforeAll(async () => ({ app, prisma } = await createApp()));
  afterAll(async () => app.close());
  beforeEach(async () => resetDatabase(prisma));

  const server = () => app.getHttpServer();
  const view = (orderNo: string) => request(server()).get(`/v1/checkout/${orderNo}`);
  const submitUtr = (orderNo: string, utr: string) =>
    request(server()).post(`/v1/checkout/${orderNo}/utr`).send({ utr });
  const approveUtr = (token: string, orderNo: string, body: Record<string, unknown>) =>
    request(server())
      .post(`/v1/merchant/orders/${orderNo}/approve-utr`)
      .set('Authorization', `Bearer ${token}`)
      .send(body);
  const rejectUtr = (token: string, orderNo: string, reason = 'Not found in bank statement') =>
    request(server())
      .post(`/v1/merchant/orders/${orderNo}/reject-utr`)
      .set('Authorization', `Bearer ${token}`)
      .send({ reason });

  async function liveMerchant(accountOverrides: Record<string, unknown> = {}) {
    const owner = await signup(app);
    await approve(prisma, owner.merchantId);
    const key = await createKey(app, owner.token, 'live');
    await createAccount(app, owner.token, accountOverrides);
    return { ...owner, key };
  }

  async function order(key: Key, body: Record<string, unknown> = {}) {
    const res = await asKey(request(server()).post('/v1/orders'), key)
      .send({ amount: '499', client_order_id: `c-${Math.random().toString(36).slice(2)}`, ...body })
      .expect(201);
    return res.body as { order_no: string; client_order_id: string };
  }

  describe('GET /v1/checkout/:orderNo', () => {
    it('returns 404 for unknown or malformed order numbers', async () => {
      await view('ORDAAAAAAAAAAAAAAAA2').expect(404);
      await view('ORDAAAAAAAAAAAAAAAAA').expect(404);
      await view(encodeURIComponent("'; DROP TABLE x;--")).expect(404);
    });

    it('shows what the page needs for a live manual UPI order, and nothing private', async () => {
      const { key } = await liveMerchant();
      const { order_no } = await order(key, { customer_email: 'buyer@mail.test', customer_mobile: '9999999999' });

      const res = await view(order_no).expect(200);
      expect(res.body).toMatchObject({
        order_no,
        status: 'pending',
        environment: 'live',
        amount: '499.00',
        payee_name: 'Shop',
        redirect_url: null,
        utr: { enabled: true, submitted: false, attempts_left: 3, review_note: null },
      });
      expect(res.body.upi_intent).toMatch(/^upi:\/\/pay\?pa=shop%40okaxis/);
      expect(res.body.merchant_name).toMatch(/^Shop /);

      const raw = JSON.stringify(res.body);
      for (const secret of ['buyer@mail.test', '9999999999', 'client_order_id', 'merchantId', 'customer']) {
        expect(raw).not.toContain(secret);
      }
    });

    it('expires a due order when the page loads it', async () => {
      const { key } = await liveMerchant();
      const { order_no } = await order(key);
      await prisma.order.update({ where: { orderNo: order_no }, data: { expiresAt: new Date(Date.now() - 1000) } });

      const res = await view(order_no).expect(200);
      expect(res.body.status).toBe('expired');
      expect(res.body.upi_intent).toBeNull();
    });
  });

  describe('customer UTR submission', () => {
    it('accepts a 12-digit UTR (spaces removed) and hides the payment link while under review', async () => {
      const { key } = await liveMerchant();
      const { order_no } = await order(key);

      const res = await submitUtr(order_no, '4123 4567 8901').expect(200);
      expect(res.body.utr).toMatchObject({ submitted: true, attempts_left: 2 });
      expect(res.body.upi_intent).toBeNull();

      const merchantView = await asKey(request(server()).get(`/v1/orders/${order_no}`), key).expect(200);
      expect(merchantView.body.utr_review).toMatchObject({
        awaiting_review: true,
        customer_utr: '412345678901',
        attempts: 1,
      });
    });

    it('rejects bad formats, a second UTR while one is under review, and non-manual orders', async () => {
      const { key, token } = await liveMerchant();
      const { order_no } = await order(key);

      for (const bad of ['12345', '41234567890a', '4123456789012']) await submitUtr(order_no, bad).expect(400);
      await submitUtr(order_no, '412345678901').expect(200);
      await submitUtr(order_no, '412345678902').expect(409);

      const sandboxKey = await createKey(app, token, 'sandbox');
      const sandboxOrder = await order(sandboxKey);
      await submitUtr(sandboxOrder.order_no, '412345678903').expect(422);
    });

    it('refuses a UTR that is already paid or pending on another order of the same merchant', async () => {
      const { key, token } = await liveMerchant();
      const first = await order(key);
      const second = await order(key);
      const third = await order(key);

      await submitUtr(first.order_no, '500000000001').expect(200);
      await submitUtr(second.order_no, '500000000001').expect(409); // pending elsewhere

      await approveUtr(token, first.order_no, { utr: '500000000001', amount_received: '499' }).expect(200);
      await submitUtr(third.order_no, '500000000001').expect(409); // already paid
    });

    it('lets two different merchants receive the same UTR string', async () => {
      const a = await liveMerchant();
      const b = await liveMerchant();
      await submitUtr((await order(a.key)).order_no, '600000000001').expect(200);
      await submitUtr((await order(b.key)).order_no, '600000000001').expect(200);
    });

    it('does not expire, cancel or free the daily limit of an order waiting for review', async () => {
      const { key } = await liveMerchant({ daily_limit: '500' });
      const { order_no } = await order(key);
      await submitUtr(order_no, '700000000001').expect(200);
      await prisma.order.update({ where: { orderNo: order_no }, data: { expiresAt: new Date(Date.now() - 1000) } });

      expect((await app.get(ExpiryService).expireDue()).expired).toBe(0);
      expect((await view(order_no).expect(200)).body.status).toBe('pending');
      await asKey(request(server()).post(`/v1/orders/${order_no}/cancel`), key).expect(409);

      // Still counts toward the ₹500 limit, so a ₹10 order does not fit.
      await asKey(request(server()).post('/v1/orders'), key)
        .send({ amount: '10', client_order_id: 'over' })
        .expect(422);
    });
  });

  describe('merchant review', () => {
    it('approves only when the UTR and amount match, records who did it, then shows the redirect', async () => {
      const { key, token, email, merchantId } = await liveMerchant();
      await request(server())
        .patch('/v1/merchant/settings')
        .set('Authorization', `Bearer ${token}`)
        .send({ allowed_redirect_domains: ['shop.test'] })
        .expect(200);
      const { order_no } = await order(key, { redirect_url: 'https://shop.test/thanks' });
      expect((await view(order_no)).body.redirect_url).toBeNull(); // not before payment

      await approveUtr(token, order_no, { utr: '800000000001', amount_received: '499' }).expect(409); // nothing submitted
      await submitUtr(order_no, '800000000001').expect(200);

      await approveUtr(token, order_no, { utr: '800000000002', amount_received: '499' }).expect(422);
      await approveUtr(token, order_no, { utr: '800000000001', amount_received: '400' }).expect(422);
      const res = await approveUtr(token, order_no, { utr: '8000 0000 0001', amount_received: '499.00' }).expect(200);
      expect(res.body).toMatchObject({ status: 'paid', utr: '800000000001', verified_by: 'merchant_utr_review' });

      const page = await view(order_no).expect(200);
      expect(page.body).toMatchObject({ status: 'paid', redirect_url: 'https://shop.test/thanks' });

      const log = await prisma.auditLog.findFirstOrThrow({ where: { action: 'order.utr_approve' } });
      expect(log.actorEmail).toBe(email);
      expect(merchantId).toBeTruthy();
    });

    it('refuses to approve a UTR while the merchant is suspended', async () => {
      const { key, token, merchantId } = await liveMerchant();
      const { order_no } = await order(key);
      await submitUtr(order_no, '810000000001').expect(200);
      await prisma.merchant.update({ where: { id: merchantId }, data: { status: 'SUSPENDED' } });

      await approveUtr(token, order_no, { utr: '810000000001', amount_received: '499' }).expect(403);
      expect((await prisma.order.findUniqueOrThrow({ where: { orderNo: order_no } })).status).toBe('PENDING');
    });

    it('waits for an in-progress suspension before approving a UTR', async () => {
      const { key, token, merchantId } = await liveMerchant();
      const { order_no } = await order(key);
      const utr = '810000000002';
      await submitUtr(order_no, utr).expect(200);

      const response = await duringMerchantSuspension(prisma, merchantId, () =>
        approveUtr(token, order_no, { utr, amount_received: '499' }),
      );
      expect(response.status).toBe(403);
      expect(await prisma.order.findUniqueOrThrow({ where: { orderNo: order_no } })).toMatchObject({
        status: 'PENDING',
        customerUtr: utr,
      });
      expect(await prisma.auditLog.count({ where: { action: 'order.utr_approve' } })).toBe(0);
      await rejectUtr(token, order_no).expect(200);
    });

    it('rejection lets the customer retry with more time, up to 3 attempts', async () => {
      const { key, token } = await liveMerchant();
      const { order_no } = await order(key);
      await prisma.order.update({ where: { orderNo: order_no }, data: { expiresAt: new Date(Date.now() + 60_000) } });

      await submitUtr(order_no, '900000000001').expect(200);
      const rejected = await rejectUtr(token, order_no, 'Amount was ₹49').expect(200);
      expect(rejected.body.utr_review).toMatchObject({
        awaiting_review: false,
        last_rejection_reason: 'Amount was ₹49',
      });
      expect(new Date(rejected.body.expires_at).getTime()).toBeGreaterThan(Date.now() + 14 * 60_000);

      const page = await view(order_no).expect(200);
      expect(page.body.utr).toMatchObject({ submitted: false, attempts_left: 2, review_note: 'Amount was ₹49' });
      expect(page.body.upi_intent).not.toBeNull();

      await submitUtr(order_no, '900000000002').expect(200);
      await rejectUtr(token, order_no).expect(200);
      await submitUtr(order_no, '900000000003').expect(200);
      await rejectUtr(token, order_no).expect(200);

      expect((await view(order_no)).body.utr.attempts_left).toBe(0);
      await submitUtr(order_no, '900000000004').expect(422);
    });

    it('lists orders waiting for review in the dashboard', async () => {
      const { key, token } = await liveMerchant();
      const waiting = await order(key);
      await order(key);
      await submitUtr(waiting.order_no, '910000000001').expect(200);

      const res = await request(server())
        .get('/v1/merchant/orders?awaiting_review=true')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      expect(res.body.data.map((o: { order_no: string }) => o.order_no)).toEqual([waiting.order_no]);

      const all = await request(server())
        .get('/v1/merchant/orders')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      expect(all.body.data).toHaveLength(2);
    });

    it('blocks other merchants and the developer role', async () => {
      const { key, token, userId } = await liveMerchant();
      const other = await liveMerchant();
      const { order_no } = await order(key);
      await submitUtr(order_no, '920000000001').expect(200);

      await approveUtr(other.token, order_no, { utr: '920000000001', amount_received: '499' }).expect(404);
      await request(server())
        .get(`/v1/merchant/orders/${order_no}`)
        .set('Authorization', `Bearer ${other.token}`)
        .expect(404);

      await prisma.membership.updateMany({ where: { userId }, data: { role: 'DEVELOPER' } });
      await approveUtr(token, order_no, { utr: '920000000001', amount_received: '499' }).expect(403);
      await request(server())
        .get(`/v1/merchant/orders/${order_no}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
    });

    it('marks exactly one order paid when the same approval is sent twice at once', async () => {
      const { key, token } = await liveMerchant();
      const { order_no } = await order(key);
      await submitUtr(order_no, '930000000001').expect(200);

      const results = await Promise.all(
        [1, 2, 3].map(() => approveUtr(token, order_no, { utr: '930000000001', amount_received: '499' })),
      );
      expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409]);
      expect(await prisma.auditLog.count({ where: { action: 'order.utr_approve' } })).toBe(1);
    });
  });

  describe('sandbox simulation', () => {
    it('marks a sandbox order paid or expired, once', async () => {
      const owner = await signup(app);
      const key = await createKey(app, owner.token, 'sandbox');
      const paid = await order(key);
      const expired = await order(key);

      const res = await request(server())
        .post(`/v1/checkout/${paid.order_no}/simulate`)
        .send({ outcome: 'paid' })
        .expect(200);
      expect(res.body.status).toBe('paid');
      const stored = await prisma.order.findUniqueOrThrow({ where: { orderNo: paid.order_no } });
      expect(stored).toMatchObject({ verifiedBy: 'SANDBOX' });
      expect(stored.utr).toMatch(/^\d{12}$/);

      await request(server()).post(`/v1/checkout/${paid.order_no}/simulate`).send({ outcome: 'expired' }).expect(409);
      await request(server())
        .post(`/v1/checkout/${expired.order_no}/simulate`)
        .send({ outcome: 'expired' })
        .expect(200);
    });

    it('cannot be used on live orders', async () => {
      const { key } = await liveMerchant();
      const { order_no } = await order(key);
      await request(server()).post(`/v1/checkout/${order_no}/simulate`).send({ outcome: 'paid' }).expect(404);
      expect((await view(order_no)).body.status).toBe('pending');
    });
  });
});
