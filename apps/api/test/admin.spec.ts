import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { PrismaService } from '../src/prisma/prisma.service';
import { asKey, createApp, createKey, makeAdmin, resetDatabase, signup } from './helpers';

type Person = Awaited<ReturnType<typeof signup>>;

describe('Admin panel API', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let admin: Person;

  beforeAll(async () => ({ app, prisma } = await createApp()));
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase(prisma);
    admin = await makeAdmin(app, prisma);
  });

  const http = () => request(app.getHttpServer());
  const auth = (who: { token: string }) => ({ Authorization: `Bearer ${who.token}` });
  const get = (path: string, who: { token: string } = admin) => http().get(`/v1/admin${path}`).set(auth(who));
  const post = (path: string, body: unknown, who: { token: string } = admin) =>
    http()
      .post(`/v1/admin${path}`)
      .set(auth(who))
      .send(body as object);

  describe('who can use it', () => {
    it('refuses everyone who is not a platform admin, and anyone not signed in', async () => {
      const merchant = await signup(app);
      for (const path of ['/merchants', `/merchants/${merchant.merchantId}`, '/audit-logs']) {
        await get(path, merchant).expect(403);
        await http().get(`/v1/admin${path}`).expect(401);
      }
      await post(`/merchants/${merchant.merchantId}/suspend`, { reason: 'x' }, merchant).expect(403);
      await http()
        .patch(`/v1/admin/merchants/${merchant.merchantId}/plan`)
        .set(auth(merchant))
        .send({ plan: 'pro' })
        .expect(403);
    });

    it('refuses an admin who has no two-factor authentication, with a code the web app can act on', async () => {
      const plain = await signup(app);
      await prisma.user.update({ where: { id: plain.userId }, data: { isAdmin: true } });
      for (const path of ['/merchants', '/audit-logs']) {
        const res = await get(path, plain).expect(403);
        expect(res.body.code).toBe('two_factor_required');
      }
    });
  });

  describe('listing merchants', () => {
    it('shows owner, verified flag and plan for each merchant', async () => {
      const verified = await signup(app, { plan: 'starter' });
      await prisma.user.update({ where: { id: verified.userId }, data: { emailVerified: new Date() } });
      const unverified = await signup(app, { plan: 'free' });

      const res = await get('/merchants').expect(200);
      const byId = new Map<
        string,
        { owner_email: string; owner_email_verified: boolean; plan: string; status: string }
      >(res.body.data.map((m: { id: string }) => [m.id, m]));
      expect(byId.get(verified.merchantId)).toMatchObject({
        owner_email: verified.email,
        owner_email_verified: true,
        plan: 'starter',
        status: 'pending_review',
      });
      expect(byId.get(unverified.merchantId)).toMatchObject({
        owner_email: unverified.email,
        owner_email_verified: false,
        plan: 'free',
      });
    });

    it('filters by status and by search (name, id and owner email), ignoring case', async () => {
      const a = await signup(app);
      const b = await signup(app);
      await prisma.merchant.update({ where: { id: a.merchantId }, data: { status: 'ACTIVE', name: 'Chai Point' } });

      const active = await get('/merchants?status=active').expect(200);
      expect(active.body.data.map((m: { id: string }) => m.id)).toEqual([a.merchantId]);
      const pending = await get('/merchants?status=pending_review').expect(200);
      expect(pending.body.data.map((m: { id: string }) => m.id)).toContain(b.merchantId);
      expect(pending.body.data.map((m: { id: string }) => m.id)).not.toContain(a.merchantId);

      const byName = await get('/merchants?q=chai%20POINT').expect(200);
      expect(byName.body.data.map((m: { id: string }) => m.id)).toEqual([a.merchantId]);
      const byEmail = await get(`/merchants?q=${encodeURIComponent(b.email.toUpperCase())}`).expect(200);
      expect(byEmail.body.data.map((m: { id: string }) => m.id)).toEqual([b.merchantId]);
      const byId = await get(`/merchants?q=${b.merchantId}`).expect(200);
      expect(byId.body.data.map((m: { id: string }) => m.id)).toEqual([b.merchantId]);

      await get('/merchants?status=banned').expect(400);
    });

    it('pages through the list with a cursor, newest first, without repeats', async () => {
      const made: string[] = [];
      for (let i = 0; i < 5; i++) made.push((await signup(app)).merchantId);

      const first = await get('/merchants?limit=3').expect(200);
      expect(first.body.data).toHaveLength(3);
      expect(first.body.next_cursor).toBeTruthy();
      const second = await get(`/merchants?limit=3&cursor=${first.body.next_cursor}`).expect(200);

      const ids = [...first.body.data, ...second.body.data].map((m: { id: string }) => m.id);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids).toEqual(expect.arrayContaining(made));
      expect(second.body.next_cursor).toBeNull();
      await get('/merchants?cursor=00000000-0000-4000-8000-000000000000').expect(404);
    });
  });

  describe('one merchant', () => {
    it('shows members, plan usage and recent admin activity', async () => {
      const owner = await signup(app, { plan: 'free' });
      const dev = await signup(app);
      await prisma.membership.create({ data: { merchantId: owner.merchantId, userId: dev.userId, role: 'DEVELOPER' } });
      await post(`/merchants/${owner.merchantId}/suspend`, { reason: 'Chargeback spike' }).expect(200);

      const res = await get(`/merchants/${owner.merchantId}`).expect(200);
      expect(res.body).toMatchObject({ id: owner.merchantId, status: 'suspended', plan: 'free' });
      expect(res.body.members.map((m: { email: string; role: string }) => [m.email, m.role])).toEqual(
        expect.arrayContaining([
          [owner.email, 'owner'],
          [dev.email, 'developer'],
        ]),
      );
      expect(res.body.plan_details.usage.team_members).toBe(2);
      expect(res.body.recent_activity[0]).toMatchObject({ action: 'merchant.suspend', actor_email: admin.email });

      const text = JSON.stringify(res.body);
      expect(text).not.toContain('passwordHash');
      expect(text).not.toContain('totp');
    });

    it('404s for an unknown merchant and 400s for a malformed id', async () => {
      await get('/merchants/00000000-0000-4000-8000-000000000000').expect(404);
      await get('/merchants/not-a-uuid').expect(400);
    });
  });

  describe('approve and suspend', () => {
    it('need a written reason, and keep it in the audit log with the old and new status', async () => {
      const merchant = await signup(app);
      await prisma.user.update({ where: { id: merchant.userId }, data: { emailVerified: new Date() } });

      await post(`/merchants/${merchant.merchantId}/approve`, {}).expect(400);
      await post(`/merchants/${merchant.merchantId}/approve`, { reason: '   ' }).expect(400);
      await post(`/merchants/${merchant.merchantId}/approve`, { reason: 'x'.repeat(501) }).expect(400);
      expect((await prisma.merchant.findUniqueOrThrow({ where: { id: merchant.merchantId } })).status).toBe(
        'PENDING_REVIEW',
      );

      await post(`/merchants/${merchant.merchantId}/approve`, { reason: 'KYC documents checked' }).expect(200);
      const [log] = await prisma.auditLog.findMany({ where: { action: 'merchant.approve' } });
      expect(log).toMatchObject({ actorEmail: admin.email, actorId: admin.userId, targetId: merchant.merchantId });
      expect(log.metadata).toEqual({ from: 'PENDING_REVIEW', to: 'ACTIVE', reason: 'KYC documents checked' });
    });

    it('will not approve a merchant whose owners have not verified their email', async () => {
      const merchant = await signup(app);
      const res = await post(`/merchants/${merchant.merchantId}/approve`, { reason: 'ok' }).expect(422);
      expect(res.body.message).toMatch(/verify their email/i);
      expect(await prisma.auditLog.count({ where: { action: 'merchant.approve' } })).toBe(0);
    });

    it('suspends a merchant without needing a verified email, and blocks its API keys at once', async () => {
      const merchant = await signup(app);
      await prisma.merchant.update({ where: { id: merchant.merchantId }, data: { status: 'ACTIVE' } });
      const key = await createKey(app, merchant.token, 'sandbox');
      await asKey(http().get('/v1/orders'), key).expect(200);

      await post(`/merchants/${merchant.merchantId}/suspend`, { reason: 'Fraud report #123' }).expect(200);
      await asKey(http().get('/v1/orders'), key).expect(403);
      const [log] = await prisma.auditLog.findMany({ where: { action: 'merchant.suspend' } });
      expect(log.metadata).toMatchObject({ from: 'ACTIVE', to: 'SUSPENDED', reason: 'Fraud report #123' });
    });

    it('404s for an unknown merchant without writing an audit row', async () => {
      await post('/merchants/00000000-0000-4000-8000-000000000000/suspend', { reason: 'x' }).expect(404);
      expect(await prisma.auditLog.count({ where: { action: 'merchant.suspend' } })).toBe(0);
    });
  });

  describe('changing a plan', () => {
    const changePlan = (merchantId: string, body: unknown) =>
      http()
        .patch(`/v1/admin/merchants/${merchantId}/plan`)
        .set(auth(admin))
        .send(body as object);

    it('changes the plan, is audited with the old and new plan, and takes effect at once', async () => {
      const merchant = await signup(app, { plan: 'free' });
      const res = await changePlan(merchant.merchantId, { plan: 'pro', reason: 'Upgrade agreed by email' }).expect(200);
      expect(res.body).toEqual({ id: merchant.merchantId, plan: 'pro', previous_plan: 'free' });

      const [log] = await prisma.auditLog.findMany({ where: { action: 'merchant.plan_change' } });
      expect(log).toMatchObject({ actorEmail: admin.email, targetId: merchant.merchantId });
      expect(log.metadata).toEqual({ from: 'free', to: 'pro', reason: 'Upgrade agreed by email' });

      const plan = await http().get('/v1/merchant/plan').set(auth(merchant)).expect(200);
      expect(plan.body.plan).toBe('pro');
      expect((await get(`/merchants/${merchant.merchantId}`).expect(200)).body.plan).toBe('pro');
    });

    it('writes nothing, and no audit row, when the plan is already that plan', async () => {
      const merchant = await signup(app, { plan: 'starter' });
      await changePlan(merchant.merchantId, { plan: 'starter', reason: 'No change' }).expect(200);
      expect(await prisma.auditLog.count({ where: { action: 'merchant.plan_change' } })).toBe(0);
    });

    it('creates the subscription when a merchant has none', async () => {
      const merchant = await signup(app, { plan: 'free' });
      await prisma.subscription.delete({ where: { merchantId: merchant.merchantId } });
      await changePlan(merchant.merchantId, { plan: 'starter', reason: 'Fixing a missing row' }).expect(200);
      expect((await prisma.subscription.findUniqueOrThrow({ where: { merchantId: merchant.merchantId } })).plan).toBe(
        'starter',
      );
    });

    it('refuses an unknown plan, an empty body and an unknown merchant', async () => {
      const merchant = await signup(app);
      await changePlan(merchant.merchantId, { plan: 'platinum', reason: 'x' }).expect(400);
      await changePlan(merchant.merchantId, { plan: 'pro' }).expect(400); // a reason is required
      await changePlan(merchant.merchantId, { plan: 'pro', reason: '   ' }).expect(400);
      await changePlan(merchant.merchantId, {}).expect(400);
      await changePlan('00000000-0000-4000-8000-000000000000', { plan: 'pro', reason: 'x' }).expect(404);
    });
  });

  describe('audit log', () => {
    it('lists newest first and filters by action, prefix, target, actor and date', async () => {
      const merchant = await signup(app);
      await prisma.user.update({ where: { id: merchant.userId }, data: { emailVerified: new Date() } });
      const other = await signup(app);
      await post(`/merchants/${merchant.merchantId}/suspend`, { reason: 'one' }).expect(200);
      await http()
        .patch(`/v1/admin/merchants/${other.merchantId}/plan`)
        .set(auth(admin))
        .send({ plan: 'starter', reason: 'Trial extended' })
        .expect(200);
      await http()
        .post('/v1/merchant/team/invites')
        .set(auth(merchant))
        .send({ email: 'x@audit.test', role: 'support' })
        .expect(201);

      const all = await get('/audit-logs').expect(200);
      const times = all.body.data.map((r: { created_at: string }) => new Date(r.created_at).getTime());
      expect([...times].sort((x, y) => y - x)).toEqual(times);

      const names = async (query: string) =>
        ((await get(`/audit-logs?${query}`).expect(200)).body.data as { action: string }[]).map((r) => r.action);
      expect(await names('action=merchant.suspend')).toEqual(['merchant.suspend']);
      expect((await names('action=merchant.')).sort()).toEqual(['merchant.plan_change', 'merchant.suspend']);
      expect(await names('action=team.')).toEqual(['team.invite']);
      expect(await names(`target_type=merchant&target_id=${other.merchantId}`)).toEqual(['merchant.plan_change']);
      expect(await names(`actor=${encodeURIComponent(merchant.email.toUpperCase())}`)).toEqual(['team.invite']);

      const today = new Date(Date.now() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
      expect((await names(`from=${today}&to=${today}&action=merchant.suspend`)).length).toBe(1);
      expect(await names('from=2001-01-01&to=2001-01-02')).toEqual([]);
      await get('/audit-logs?from=yesterday').expect(400);
    });

    it('pages with a cursor and never repeats a row', async () => {
      for (let i = 0; i < 4; i++) await signup(app);
      const merchants = await prisma.merchant.findMany();
      for (const m of merchants) await post(`/merchants/${m.id}/suspend`, { reason: `r${m.id}` }).expect(200);

      const first = await get('/audit-logs?limit=3').expect(200);
      expect(first.body.data).toHaveLength(3);
      const second = await get(`/audit-logs?limit=3&cursor=${first.body.next_cursor}`).expect(200);
      const ids = [...first.body.data, ...second.body.data].map((r: { id: string }) => r.id);
      expect(new Set(ids).size).toBe(ids.length);
      await get('/audit-logs?cursor=00000000-0000-4000-8000-000000000000').expect(404);
    });

    it('never shows a password hash, token or secret', async () => {
      const merchant = await signup(app);
      await prisma.user.update({ where: { id: merchant.userId }, data: { emailVerified: new Date() } });
            await http()
        .post('/v1/merchant/team/invites')
        .set(auth(merchant))
        .send({ email: 'y@audit.test', role: 'developer' })
        .expect(201);
      const text = JSON.stringify((await get('/audit-logs?limit=100').expect(200)).body);
      expect(text).not.toMatch(/passwordHash|tokenHash|secretEnc|argon2/);
    });
  });
});
