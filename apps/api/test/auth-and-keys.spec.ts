import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { MAX_LOGIN_TRIES } from '../src/auth/auth.service';
import type { PrismaService } from '../src/prisma/prisma.service';
import { approve, asKey, createApp, createKey, makeAdmin, resetDatabase, signup } from './helpers';

describe('Auth, API keys and merchant settings', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  beforeAll(async () => ({ app, prisma } = await createApp()));
  afterAll(async () => app.close());
  beforeEach(async () => resetDatabase(prisma));

  describe('signup and login', () => {
    it('creates a user, a merchant pending review, and an owner membership', async () => {
      const { token, merchantId } = await signup(app);
      const me = await request(app.getHttpServer()).get('/v1/auth/me').set('Authorization', `Bearer ${token}`);
      expect(me.body.user.role).toBe('owner');
      expect(me.body.merchant).toMatchObject({ id: merchantId, status: 'pending_review' });
    });

    it('stores an argon2id hash, never the password', async () => {
      const { email } = await signup(app);
      const user = await prisma.user.findUniqueOrThrow({ where: { email } });
      expect(user.passwordHash).toMatch(/^\$argon2id\$/);
    });

    it('rejects a duplicate email with 409', async () => {
      const { email } = await signup(app);
      await request(app.getHttpServer())
        .post('/v1/auth/signup')
        .send({ name: 'X', business_name: 'Y', email, password: 'another-long-password' })
        .expect(409);
    });

    it('rejects a short password with 400', async () => {
      await request(app.getHttpServer())
        .post('/v1/auth/signup')
        .send({ name: 'X', business_name: 'Y', email: 'a@b.test', password: 'short' })
        .expect(400);
    });

    it('logs in with the right password and gives the same error for a wrong password or unknown email', async () => {
      const { email } = await signup(app);
      await request(app.getHttpServer())
        .post('/v1/auth/login')
        .send({ email, password: 'correct-horse-battery' })
        .expect(200);

      const wrong = await request(app.getHttpServer())
        .post('/v1/auth/login')
        .send({ email, password: 'nope' })
        .expect(401);
      const unknown = await request(app.getHttpServer())
        .post('/v1/auth/login')
        .send({ email: 'ghost@shop.test', password: 'nope' })
        .expect(401);
      expect(wrong.body.message).toBe(unknown.body.message);
    });

    it('locks an account after 10 tries in 15 minutes, with the same answer, until the window ends', async () => {
      const { email, userId } = await signup(app);
      const login = (password: string) => request(app.getHttpServer()).post('/v1/auth/login').send({ email, password });
      // More tries than the limit at once: every one is counted, none is lost to a race.
      await Promise.all(Array.from({ length: MAX_LOGIN_TRIES + 5 }, () => login('nope').expect(401)));
      expect(await prisma.user.findUniqueOrThrow({ where: { id: userId } })).toMatchObject({
        loginFailCount: MAX_LOGIN_TRIES + 5,
      });

      const locked = await login('correct-horse-battery').expect(401);
      expect(locked.body.message).toBe('Invalid email or password.');

      // An old window does not count.
      await prisma.user.update({
        where: { id: userId },
        data: { loginFailWindowStart: new Date(Date.now() - 16 * 60_000) },
      });
      await login('correct-horse-battery').expect(200);
      expect(await prisma.user.findUniqueOrThrow({ where: { id: userId } })).toMatchObject({ loginFailCount: 0 });
    });

    it('makes the login counter round trip for an unknown email without changing accounts', async () => {
      const { userId } = await signup(app);
      const counterQuery = jest.spyOn(prisma, '$queryRaw');
      try {
        await request(app.getHttpServer())
          .post('/v1/auth/login')
          .send({ email: 'ghost@shop.test', password: 'nope' })
          .expect(401);
        expect(counterQuery).toHaveBeenCalledTimes(1);
      } finally {
        counterQuery.mockRestore();
      }
      expect(await prisma.user.findUniqueOrThrow({ where: { id: userId } })).toMatchObject({
        loginFailCount: 0,
        loginFailWindowStart: null,
      });
    });

    it('rejects dashboard routes without a valid token', async () => {
      await request(app.getHttpServer()).get('/v1/merchant/settings').expect(401);
      await request(app.getHttpServer())
        .get('/v1/merchant/settings')
        .set('Authorization', 'Bearer garbage')
        .expect(401);
    });
  });

  describe('API keys', () => {
    it('issues sandbox keys before approval but refuses live keys', async () => {
      const { token } = await signup(app);
      const sandbox = await createKey(app, token, 'sandbox');
      expect(sandbox.key).toMatch(/^test_[0-9a-f]{24}$/);
      expect(sandbox.secret).toMatch(/^sk_test_/);

      await request(app.getHttpServer())
        .post('/v1/merchant/api-keys')
        .set('Authorization', `Bearer ${token}`)
        .send({ environment: 'live' })
        .expect(403);
    });

    it('issues live keys after approval and stores only the secret hash', async () => {
      const { token, merchantId } = await signup(app);
      await approve(prisma, merchantId);
      const live = await createKey(app, token, 'live');
      expect(live.key).toMatch(/^live_/);

      const stored = await prisma.apiKey.findUniqueOrThrow({ where: { prefix: live.key } });
      expect(stored.secretHash).toMatch(/^[0-9a-f]{64}$/);
      expect(stored.secretHash).not.toContain(live.secret);

      const listed = await request(app.getHttpServer())
        .get('/v1/merchant/api-keys')
        .set('Authorization', `Bearer ${token}`);
      expect(JSON.stringify(listed.body)).not.toContain(live.secret);
    });

    it('rejects a wrong secret, an unknown key and a revoked key', async () => {
      const { token } = await signup(app);
      const key = await createKey(app, token, 'sandbox');
      const server = app.getHttpServer();

      await asKey(request(server).get('/v1/orders'), key).expect(200);
      await asKey(request(server).get('/v1/orders'), { key: key.key, secret: 'sk_test_wrong' }).expect(401);
      await asKey(request(server).get('/v1/orders'), { key: 'test_unknown', secret: key.secret }).expect(401);
      await request(server).get('/v1/orders').expect(401);

      await request(server)
        .delete(`/v1/merchant/api-keys/${key.id}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(204);
      await asKey(request(server).get('/v1/orders'), key).expect(401);
    });

    it('blocks all API access for a suspended merchant', async () => {
      const { token, merchantId } = await signup(app);
      const key = await createKey(app, token, 'sandbox');
      await prisma.merchant.update({ where: { id: merchantId }, data: { status: 'SUSPENDED' } });
      await asKey(request(app.getHttpServer()).get('/v1/orders'), key).expect(403);
    });
  });

  describe('admin approval', () => {
    it('lets an admin approve a merchant and writes an audit log; non-admins get 403', async () => {
      const merchant = await signup(app);
      const stranger = await signup(app);
      const admin = await makeAdmin(app, prisma);
      const server = app.getHttpServer();
      const approveAs = (token: string) =>
        request(server)
          .post(`/v1/admin/merchants/${merchant.merchantId}/approve`)
          .set('Authorization', `Bearer ${token}`)
          .send({ reason: 'Documents checked' });

      await approveAs(stranger.token).expect(403);
      await approveAs(admin.token).expect(422); // the owner has not verified their email yet

      await prisma.user.update({ where: { id: merchant.userId }, data: { emailVerified: new Date() } });
      const res = await approveAs(admin.token).expect(200);
      expect(res.body.status).toBe('active');

      const log = await prisma.auditLog.findFirstOrThrow({ where: { targetId: merchant.merchantId } });
      expect(log).toMatchObject({ action: 'merchant.approve', actorEmail: admin.email });
      expect(log.metadata).toMatchObject({ reason: 'Documents checked' });
    });
  });

  describe('settings', () => {
    it('updates rotation mode and redirect domains, and rejects invalid domains', async () => {
      const { token } = await signup(app);
      const server = app.getHttpServer();

      const res = await request(server)
        .patch('/v1/merchant/settings')
        .set('Authorization', `Bearer ${token}`)
        .send({ rotation_mode: 'default_first', allowed_redirect_domains: ['Shop.Example.com', 'shop.example.com'] })
        .expect(200);
      expect(res.body).toMatchObject({
        rotation_mode: 'default_first',
        allowed_redirect_domains: ['shop.example.com'],
      });

      await request(server)
        .patch('/v1/merchant/settings')
        .set('Authorization', `Bearer ${token}`)
        .send({ allowed_redirect_domains: ['https://evil.test/path'] })
        .expect(400);
    });
  });
});
