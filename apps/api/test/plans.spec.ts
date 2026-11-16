import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { startOfIstMonth } from '../src/common/time';
import { PLANS } from '../src/plans/plans';
import type { PrismaService } from '../src/prisma/prisma.service';
import { approve, asKey, createApp, createKey, getEmail, resetDatabase, signup } from './helpers';

type Owner = Awaited<ReturnType<typeof signup>>;
const DAY = 24 * 60 * 60 * 1000;

describe('Plans and limits', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  beforeAll(async () => ({ app, prisma } = await createApp()));
  afterAll(async () => app.close());
  beforeEach(async () => resetDatabase(prisma));

  const http = () => request(app.getHttpServer());
  const auth = (owner: { token: string }) => ({ Authorization: `Bearer ${owner.token}` });
  const freeOwner = async () => {
    const owner = await signup(app, { plan: 'free' });
    await prisma.user.update({ where: { id: owner.userId }, data: { emailVerified: new Date() } });
    return owner;
  };
  const setPlan = (merchantId: string, plan: string) =>
    prisma.subscription.update({ where: { merchantId }, data: { plan } });

  /** Inserts orders straight into the table: far quicker than creating hundreds through the API. */
  async function insertOrders(
    merchantId: string,
    count: number,
    options: { environment?: 'LIVE' | 'SANDBOX'; createdAt?: Date } = {},
  ) {
    const environment = options.environment ?? 'LIVE';
    const tag = `${environment}-${options.createdAt?.getTime() ?? 'now'}-${Math.random().toString(36).slice(2)}`;
    await prisma.order.createMany({
      data: Array.from({ length: count }, (_, i) => ({
        orderNo: `BULK${tag}-${i}`,
        merchantId,
        environment,
        clientOrderId: `bulk-${tag}-${i}`,
        amountPaise: 1000n,
        expiresAt: new Date(Date.now() + DAY),
        createdAt: options.createdAt,
      })),
    });
  }

  /** An approved free-plan merchant that can create live orders (live key + one payment account). */
  async function liveMerchant() {
    const owner = await freeOwner();
    await approve(prisma, owner.merchantId);
    const key = await createKey(app, owner.token, 'live');
    await http()
      .post('/v1/merchant/payment-accounts')
      .set(auth(owner))
      .send({ provider: 'manual_upi', label: 'Main', upi_id: 'shop@okaxis', payee_name: 'Shop' })
      .expect(201);
    return { owner, key };
  }

  let orderCounter = 0;
  const createOrder = (key: { key: string; secret: string }) => {
    orderCounter += 1;
    return asKey(http().post('/v1/orders'), key).send({
      amount: '10.00',
      client_order_id: `plan-${orderCounter}-${Date.now()}`,
    });
  };

  describe('the plans themselves', () => {
    it('lists every plan publicly, with the numbers from plans.ts and nothing else', async () => {
      const res = await http().get('/v1/plans').expect(200);
      expect(res.body).toEqual({
        data: Object.values(PLANS).map((plan) => ({
          id: plan.id,
          name: plan.name,
          limits: {
            live_orders_per_month: plan.limits.liveOrdersPerMonth,
            webhook_endpoints: plan.limits.webhookEndpoints,
            team_members: plan.limits.teamMembers,
            payment_accounts: plan.limits.paymentAccounts,
          },
        })),
      });
      expect(res.body.data.map((plan: { id: string }) => plan.id)).toEqual(['free', 'starter', 'pro']);
    });

    it('gives a new merchant the free plan, with this month as its period', async () => {
      const owner = await freeOwner();
      const sub = await prisma.subscription.findUniqueOrThrow({ where: { merchantId: owner.merchantId } });
      expect(sub.plan).toBe('free');
      expect(sub.periodStart.getTime()).toBe(startOfIstMonth().getTime());
      expect(sub.periodEnd.getTime()).toBeGreaterThan(Date.now());
    });

    it('shows the plan, its limits and the usage to every role', async () => {
      const owner = await freeOwner();
      for (const role of ['DEVELOPER', 'SUPPORT'] as const) {
        const member = await signup(app);
        await prisma.membership.create({ data: { merchantId: owner.merchantId, userId: member.userId, role } });
        await http()
          .post('/v1/auth/switch-merchant')
          .set(auth(member))
          .send({ merchant_id: owner.merchantId })
          .expect(200);
        const res = await http().get('/v1/merchant/plan').set(auth(member)).expect(200);
        expect(res.body).toMatchObject({ plan: 'free', name: 'Free' });
      }

      const res = await http().get('/v1/merchant/plan').set(auth(owner)).expect(200);
      expect(res.body.limits).toEqual({
        live_orders_per_month: PLANS.free.limits.liveOrdersPerMonth,
        webhook_endpoints: PLANS.free.limits.webhookEndpoints,
        team_members: PLANS.free.limits.teamMembers,
        payment_accounts: PLANS.free.limits.paymentAccounts,
      });
      expect(res.body.usage).toEqual({
        live_orders_this_month: 0,
        webhook_endpoints: 0,
        team_members: 3, // the owner and the two members added above
        payment_accounts: 0,
      });
      await http().get('/v1/merchant/plan').expect(401);
    });

    it('counts a missing subscription, or an unknown plan name, as free and never as unlimited', async () => {
      const owner = await freeOwner();
      await prisma.subscription.delete({ where: { merchantId: owner.merchantId } });
      expect((await http().get('/v1/merchant/plan').set(auth(owner)).expect(200)).body.plan).toBe('free');

      await prisma.subscription.create({
        data: { merchantId: owner.merchantId, plan: 'enterprise-plus', periodStart: new Date(), periodEnd: new Date() },
      });
      const res = await http().get('/v1/merchant/plan').set(auth(owner)).expect(200);
      expect(res.body.plan).toBe('free');
      expect(res.body.limits.live_orders_per_month).toBe(PLANS.free.limits.liveOrdersPerMonth);
    });

    it('has limits that grow with each plan', () => {
      const [free, starter, pro] = [PLANS.free.limits, PLANS.starter.limits, PLANS.pro.limits];
      for (const key of Object.keys(free) as (keyof typeof free)[]) {
        expect(starter[key]).toBeGreaterThan(free[key]);
        expect(pro[key]).toBeGreaterThan(starter[key]);
      }
    });
  });

  describe('live orders per month', () => {
    const LIMIT = PLANS.free.limits.liveOrdersPerMonth;

    it('allows orders up to the limit and then refuses with a clear 422', async () => {
      const { owner, key } = await liveMerchant();
      await insertOrders(owner.merchantId, LIMIT - 1);

      await createOrder(key).expect(201); // the 200th
      const res = await createOrder(key).expect(422);
      expect(res.body).toMatchObject({ code: 'plan_limit_reached', limit: 'live_orders_per_month', plan: 'free' });
      expect(res.body.message).toMatch(/Free plan allows 200 live orders per month/);
      expect(await prisma.order.count({ where: { merchantId: owner.merchantId, environment: 'LIVE' } })).toBe(LIMIT);

      const plan = await http().get('/v1/merchant/plan').set(auth(owner)).expect(200);
      expect(plan.body.usage.live_orders_this_month).toBe(LIMIT);
    });

    it('lets only one of two parallel orders at the limit through', async () => {
      const { owner, key } = await liveMerchant();
      await insertOrders(owner.merchantId, LIMIT - 1);

      const results = await Promise.all([createOrder(key), createOrder(key)]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 422]);
      expect(await prisma.order.count({ where: { merchantId: owner.merchantId, environment: 'LIVE' } })).toBe(LIMIT);
    });

    it('does not count sandbox orders, or live orders from an earlier month', async () => {
      const { owner, key } = await liveMerchant();
      await insertOrders(owner.merchantId, LIMIT, { environment: 'SANDBOX' });
      await insertOrders(owner.merchantId, LIMIT, { createdAt: new Date(startOfIstMonth().getTime() - DAY) });

      await createOrder(key).expect(201);
      const plan = await http().get('/v1/merchant/plan').set(auth(owner)).expect(200);
      expect(plan.body.usage.live_orders_this_month).toBe(1);
    });

    it('still lets sandbox orders through when the live limit is used up', async () => {
      const { owner } = await liveMerchant();
      const sandboxKey = await createKey(app, owner.token, 'sandbox');
      await insertOrders(owner.merchantId, LIMIT);

      await asKey(http().post('/v1/orders'), sandboxKey)
        .send({ amount: '10.00', client_order_id: 'sandbox-ok' })
        .expect(201);
    });

    it('lets a bigger plan go past the free limit', async () => {
      const { owner, key } = await liveMerchant();
      await insertOrders(owner.merchantId, LIMIT);
      await createOrder(key).expect(422);

      await setPlan(owner.merchantId, 'starter');
      await createOrder(key).expect(201);
    });
  });

  describe('webhook endpoints', () => {
    const endpoint = (owner: Owner, environment: 'live' | 'sandbox', n: number) =>
      http()
        .post('/v1/merchant/webhook-endpoints')
        .set(auth(owner))
        .send({ url: `https://hooks.example.com/${environment}/${n}`, environment });

    it('allows the plan’s total, live and sandbox together, then refuses', async () => {
      const owner = await freeOwner();
      await approve(prisma, owner.merchantId);
      await endpoint(owner, 'live', 1).expect(201);
      await endpoint(owner, 'sandbox', 1).expect(201);

      const refused = await endpoint(owner, 'live', 2).expect(422);
      expect(refused.body).toMatchObject({ code: 'plan_limit_reached', limit: 'webhook_endpoints' });
      expect(refused.body.message).toMatch(/Free plan allows 2 webhook endpoints/);
      await endpoint(owner, 'sandbox', 2).expect(422);
    });

    it('frees a slot when an endpoint is deleted', async () => {
      const owner = await freeOwner();
      const first = await endpoint(owner, 'live', 1).expect(201);
      await endpoint(owner, 'live', 2).expect(201);
      await endpoint(owner, 'live', 3).expect(422);

      await http().delete(`/v1/merchant/webhook-endpoints/${first.body.id}`).set(auth(owner)).expect(204);
      await endpoint(owner, 'live', 3).expect(201);
    });

    it('lets only one of two parallel creations at the limit through', async () => {
      const owner = await freeOwner();
      await endpoint(owner, 'live', 1).expect(201);

      const results = await Promise.all([endpoint(owner, 'live', 2), endpoint(owner, 'sandbox', 2)]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 422]);
      expect(await prisma.webhookEndpoint.count({ where: { merchantId: owner.merchantId } })).toBe(2);
    });

    it('lets a bigger plan have more, but the 5 per environment cap still holds', async () => {
      const owner = await freeOwner();
      await setPlan(owner.merchantId, 'pro');
      for (let i = 1; i <= 5; i++) await endpoint(owner, 'live', i).expect(201);
      await endpoint(owner, 'live', 6).expect(422); // the older per-environment ceiling, not the plan
      await endpoint(owner, 'sandbox', 1).expect(201);
    });
  });

  describe('team members', () => {
    const invite = (owner: Owner, email: string) =>
      http().post('/v1/merchant/team/invites').set(auth(owner)).send({ email, role: 'support' });

    it('counts invites that are still open as seats, and refuses when none is left', async () => {
      const owner = await freeOwner();
      await invite(owner, 'one@plan.test').expect(201); // owner + this invite = 2 of 2
      const refused = await invite(owner, 'two@plan.test').expect(422);
      expect(refused.body).toMatchObject({ code: 'plan_limit_reached', limit: 'team_members' });
      expect(refused.body.message).toMatch(/Free plan allows 2 team members/);
    });

    it('frees the seat when an invite is withdrawn, and does not count a re-invite twice', async () => {
      const owner = await freeOwner();
      await invite(owner, 'one@plan.test').expect(201);
      await invite(owner, 'one@plan.test').expect(201); // replaces the first: still 2 of 2
      await invite(owner, 'two@plan.test').expect(422);

      const list = await http().get('/v1/merchant/team/invites').set(auth(owner)).expect(200);
      expect(list.body.data).toHaveLength(1);
      await http().delete(`/v1/merchant/team/invites/${list.body.data[0].id}`).set(auth(owner)).expect(204);
      await invite(owner, 'two@plan.test').expect(201);
    });

    it('does not count expired invites', async () => {
      const owner = await freeOwner();
      await invite(owner, 'old@plan.test').expect(201);
      await invite(owner, 'new@plan.test').expect(422);
      await prisma.merchantInvite.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
      await invite(owner, 'new@plan.test').expect(201);
    });

    it('refuses to let someone join when the team is already full when they accept', async () => {
      const owner = await freeOwner();
      await invite(owner, 'late@plan.test').expect(201);
      const { token } = await getEmail('late@plan.test', 'invited');

      // Someone else took the second seat by another route (an admin, or an earlier plan with more room).
      const other = await signup(app);
      await prisma.membership.create({ data: { merchantId: owner.merchantId, userId: other.userId, role: 'SUPPORT' } });

      const res = await http()
        .post('/v1/auth/invites/accept')
        .send({ token, name: 'Late', password: 'correct-horse-battery' })
        .expect(422);
      expect(res.body.code).toBe('plan_limit_reached');
      expect(await prisma.user.count({ where: { email: 'late@plan.test' } })).toBe(0);
      // Nothing was spent: once there is room again the same link works.
      await prisma.membership.deleteMany({ where: { userId: other.userId, merchantId: owner.merchantId } });
      await http()
        .post('/v1/auth/invites/accept')
        .send({ token, name: 'Late', password: 'correct-horse-battery' })
        .expect(200);
    });

    it('lets only one of two parallel invites at the limit through', async () => {
      const owner = await freeOwner();
      await setPlan(owner.merchantId, 'starter'); // 5 seats
      for (let i = 0; i < 3; i++) await invite(owner, `fill${i}@plan.test`).expect(201); // 4 of 5

      const results = await Promise.all([invite(owner, 'a@plan.test'), invite(owner, 'b@plan.test')]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 422]);
    });
  });

  describe('active payment accounts', () => {
    const account = (owner: Owner, label: string) =>
      http()
        .post('/v1/merchant/payment-accounts')
        .set(auth(owner))
        .send({ provider: 'manual_upi', label, upi_id: `${label}@okaxis`, payee_name: 'Shop' });
    const patch = (owner: Owner, id: string, body: Record<string, unknown>) =>
      http().patch(`/v1/merchant/payment-accounts/${id}`).set(auth(owner)).send(body);

    it('allows the plan’s number of active accounts, then refuses', async () => {
      const owner = await freeOwner();
      await account(owner, 'one').expect(201);
      await account(owner, 'two').expect(201);
      const refused = await account(owner, 'three').expect(422);
      expect(refused.body).toMatchObject({ code: 'plan_limit_reached', limit: 'payment_accounts' });
      expect(refused.body.message).toMatch(/Free plan allows 2 active payment accounts/);
    });

    it('frees a slot when an account is deactivated, and checks again when it is turned back on', async () => {
      const owner = await freeOwner();
      const one = await account(owner, 'one').expect(201);
      await account(owner, 'two').expect(201);

      await patch(owner, one.body.id, { active: false }).expect(200);
      await account(owner, 'three').expect(201); // 2 active again
      const refused = await patch(owner, one.body.id, { active: true }).expect(422);
      expect(refused.body.code).toBe('plan_limit_reached');
      await patch(owner, one.body.id, { label: 'renamed' }).expect(200); // changes that do not add a slot are fine
    });

    it('lets only one of two parallel creations at the limit through', async () => {
      const owner = await freeOwner();
      await account(owner, 'one').expect(201);
      const results = await Promise.all([account(owner, 'acct-a'), account(owner, 'acct-b')]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 422]);
      expect(await prisma.paymentAccount.count({ where: { merchantId: owner.merchantId, active: true } })).toBe(2);
    });

    it('lets a bigger plan have more', async () => {
      const owner = await freeOwner();
      await setPlan(owner.merchantId, 'starter');
      for (let i = 0; i < 5; i++) await account(owner, `acct${i}`).expect(201);
      await account(owner, 'six').expect(422);
    });
  });
});
