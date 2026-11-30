import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { sha256Hex } from '../src/common/crypto';
import type { PrismaService } from '../src/prisma/prisma.service';
import { createApp, resetDatabase, signup } from './helpers';

const PASSWORD = 'correct-horse-battery';
const HOUR = 60 * 60 * 1000;

describe('Sessions', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  beforeAll(async () => ({ app, prisma } = await createApp()));
  afterAll(async () => app.close());
  beforeEach(async () => resetDatabase(prisma));

  const http = () => request(app.getHttpServer());
  const me = (token: string) => http().get('/v1/auth/me').set('Authorization', `Bearer ${token}`);
  const login = async (email: string) => {
    const res = await http().post('/v1/auth/login').send({ email, password: PASSWORD }).expect(200);
    return res.body.access_token as string;
  };
  const sessionRow = (token: string) => prisma.session.findUniqueOrThrow({ where: { tokenHash: sha256Hex(token) } });

  describe('token handling', () => {
    it('returns the token once at signup and login, and stores only its SHA-256', async () => {
      const { token, email } = await signup(app);
      const row = await sessionRow(token);
      expect(row.tokenHash).toBe(sha256Hex(token));

      const res = await http().post('/v1/auth/login').send({ email, password: PASSWORD }).expect(200);
      expect(res.body).toMatchObject({ token_type: 'Bearer' });
      expect(res.body.access_token).toHaveLength(43); // 32 random bytes, base64url
      expect(new Date(res.body.expires_at).getTime()).toBeGreaterThan(Date.now() + 6 * 24 * HOUR);
      expect(res.body.expires_in).toBeUndefined();

      const stored = await prisma.session.findMany();
      expect(JSON.stringify(stored)).not.toContain(token);
      expect(JSON.stringify(stored)).not.toContain(res.body.access_token);
    });

    it('never shows a token or hash in me or the session list', async () => {
      const { token } = await signup(app);
      const list = await http().get('/v1/auth/sessions').set('Authorization', `Bearer ${token}`).expect(200);
      const body = JSON.stringify([list.body, (await me(token)).body]);
      expect(body).not.toContain(token);
      expect(body).not.toContain(sha256Hex(token));
      expect(body).not.toMatch(/token/i);
    });

    it('rejects a missing, malformed or unknown token', async () => {
      await http().get('/v1/auth/me').expect(401);
      await http().get('/v1/auth/me').set('Authorization', 'Basic abc').expect(401);
      await http().get('/v1/auth/me').set('Authorization', 'Bearer not-a-real-token').expect(401);
    });
  });

  describe('lifetime', () => {
    it('stops working after the 7-day absolute expiry', async () => {
      const { token } = await signup(app);
      await me(token).expect(200);
      await prisma.session.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
      await me(token).expect(401);
    });

    it('stops working after 12 hours idle, but not after 11', async () => {
      const { token } = await signup(app);
      await prisma.session.updateMany({ data: { lastSeenAt: new Date(Date.now() - 11 * HOUR) } });
      await me(token).expect(200);

      await prisma.session.updateMany({ data: { lastSeenAt: new Date(Date.now() - 13 * HOUR) } });
      await me(token).expect(401);
    });

    it('writes lastSeenAt at most once a minute', async () => {
      const { token } = await signup(app);
      const before = (await sessionRow(token)).lastSeenAt;
      await me(token).expect(200);
      expect((await sessionRow(token)).lastSeenAt.getTime()).toBe(before.getTime());

      const old = new Date(Date.now() - 5 * 60 * 1000);
      await prisma.session.updateMany({ data: { lastSeenAt: old } });
      await me(token).expect(200);
      expect((await sessionRow(token)).lastSeenAt.getTime()).toBeGreaterThan(old.getTime() + 4 * 60 * 1000);
    });
  });

  describe('logout and revocation', () => {
    it('logout ends only the current session', async () => {
      const { token, email } = await signup(app);
      const other = await login(email);

      await http().post('/v1/auth/logout').set('Authorization', `Bearer ${token}`).expect(204);
      await me(token).expect(401);
      await me(other).expect(200);
    });

    it('logout-others keeps the current session and ends the rest', async () => {
      const { token, email } = await signup(app);
      const second = await login(email);
      const third = await login(email);

      const res = await http().post('/v1/auth/logout-others').set('Authorization', `Bearer ${second}`).expect(200);
      expect(res.body.revoked).toBe(2);
      await me(second).expect(200);
      await me(token).expect(401);
      await me(third).expect(401);
    });

    it('lists active sessions with the current one marked', async () => {
      const { token, email } = await signup(app);
      const second = await login(email);
      await http().post('/v1/auth/logout').set('Authorization', `Bearer ${token}`).expect(204);

      const res = await http().get('/v1/auth/sessions').set('Authorization', `Bearer ${second}`).expect(200);
      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0]).toMatchObject({ current: true });
      expect(Object.keys(res.body.data[0]).sort()).toEqual(
        ['created_at', 'current', 'expires_at', 'id', 'ip', 'last_seen_at', 'user_agent'].sort(),
      );
    });

    it('revokes one specific session, and 404s on another user’s session or an unknown id', async () => {
      const a = await signup(app);
      const b = await signup(app);
      const aSecond = await login(a.email);
      const aSecondId = (await sessionRow(aSecond)).id;
      const bId = (await sessionRow(b.token)).id;

      await http().delete(`/v1/auth/sessions/${bId}`).set('Authorization', `Bearer ${a.token}`).expect(404);
      await me(b.token).expect(200);
      await http()
        .delete('/v1/auth/sessions/00000000-0000-4000-8000-000000000000')
        .set('Authorization', `Bearer ${a.token}`)
        .expect(404);

      await http().delete(`/v1/auth/sessions/${aSecondId}`).set('Authorization', `Bearer ${a.token}`).expect(204);
      await me(aSecond).expect(401);
      await me(a.token).expect(200);
    });

    it('records where a session came from', async () => {
      const { email } = await signup(app);
      const res = await http()
        .post('/v1/auth/login')
        .set('User-Agent', 'JestBrowser/1.0')
        .send({ email, password: PASSWORD })
        .expect(200);
      const row = await sessionRow(res.body.access_token);
      expect(row.userAgent).toBe('JestBrowser/1.0');
      expect(row.ip).toBeTruthy();
    });
  });

  describe('change password', () => {
    const change = (token: string, body: Record<string, unknown>) =>
      http().post('/v1/auth/change-password').set('Authorization', `Bearer ${token}`).send(body);

    it('needs the current password', async () => {
      const { token } = await signup(app);
      await change(token, { current_password: 'wrong-password', new_password: 'a-brand-new-password' }).expect(401);
      await change(token, { current_password: PASSWORD, new_password: 'short' }).expect(400);
    });

    it('keeps the current session, kills the others, and switches to the new password', async () => {
      const { token, email } = await signup(app);
      const other = await login(email);

      await change(token, { current_password: PASSWORD, new_password: 'a-brand-new-password' }).expect(204);
      await me(token).expect(200);
      await me(other).expect(401);

      await http().post('/v1/auth/login').send({ email, password: PASSWORD }).expect(401);
      await http().post('/v1/auth/login').send({ email, password: 'a-brand-new-password' }).expect(200);
    });

    it('accepts the tenth password check even when sign-in is locked', async () => {
      const { token, userId } = await signup(app);
      const now = new Date();
      await prisma.user.update({
        where: { id: userId },
        data: {
          loginFailCount: 10,
          loginFailWindowStart: now,
          passwordCheckFailCount: 9,
          passwordCheckWindowStart: now,
        },
      });

      await change(token, { current_password: PASSWORD, new_password: 'a-brand-new-password' }).expect(204);
      expect(await prisma.user.findUniqueOrThrow({ where: { id: userId } })).toMatchObject({
        loginFailCount: 10,
        loginFailWindowStart: now,
        passwordCheckFailCount: 0,
        passwordCheckWindowStart: null,
      });
    });

    it('lets only one of two parallel changes with the same current password succeed', async () => {
      const { token } = await signup(app);
      const results = await Promise.all([
        change(token, { current_password: PASSWORD, new_password: 'first-new-password' }),
        change(token, { current_password: PASSWORD, new_password: 'second-new-password' }),
      ]);
      expect(results.map(({ status }) => status).sort()).toEqual([204, 401]);
    });
  });

  describe('active merchant', () => {
    async function addMembership(userId: string, role: 'OWNER' | 'DEVELOPER' | 'SUPPORT') {
      const merchant = await prisma.merchant.create({ data: { name: 'Second Shop' } });
      await prisma.membership.create({ data: { merchantId: merchant.id, userId, role } });
      return merchant.id;
    }

    it('lists every membership in me and marks the active one', async () => {
      const { token, merchantId, userId } = await signup(app);
      const secondId = await addMembership(userId, 'SUPPORT');

      const res = await me(token).expect(200);
      expect(res.body.memberships).toHaveLength(2);
      expect(res.body.memberships.find((m: { active: boolean }) => m.active)).toMatchObject({
        merchant_id: merchantId,
        role: 'owner',
      });
      expect(res.body.memberships.map((m: { merchant_id: string }) => m.merchant_id)).toContain(secondId);
    });

    it('switches the session to another merchant the user belongs to, and the role follows', async () => {
      const { token, userId } = await signup(app);
      const secondId = await addMembership(userId, 'SUPPORT');

      const res = await http()
        .post('/v1/auth/switch-merchant')
        .set('Authorization', `Bearer ${token}`)
        .send({ merchant_id: secondId })
        .expect(200);
      expect(res.body).toMatchObject({ merchant: { id: secondId, name: 'Second Shop' }, role: 'support' });

      const after = await me(token).expect(200);
      expect(after.body.merchant.id).toBe(secondId);
      expect(after.body.user.role).toBe('support');
      // SUPPORT cannot read settings, so the role really changed with the merchant.
      await http().get('/v1/merchant/settings').set('Authorization', `Bearer ${token}`).expect(403);
    });

    it('switches only that session, not the user’s other sessions', async () => {
      const { token, email, merchantId, userId } = await signup(app);
      const other = await login(email);
      const secondId = await addMembership(userId, 'DEVELOPER');

      await http()
        .post('/v1/auth/switch-merchant')
        .set('Authorization', `Bearer ${token}`)
        .send({ merchant_id: secondId })
        .expect(200);
      expect((await me(other)).body.merchant.id).toBe(merchantId);
    });

    it('refuses a merchant the user does not belong to', async () => {
      const a = await signup(app);
      const b = await signup(app);
      await http()
        .post('/v1/auth/switch-merchant')
        .set('Authorization', `Bearer ${a.token}`)
        .send({ merchant_id: b.merchantId })
        .expect(404);
      await http()
        .post('/v1/auth/switch-merchant')
        .set('Authorization', `Bearer ${a.token}`)
        .send({ merchant_id: 'not-a-uuid' })
        .expect(400);
      expect((await me(a.token)).body.merchant.id).toBe(a.merchantId);
    });

    it('ends the session when the user is removed from the merchant it acts for', async () => {
      const { token, userId, merchantId } = await signup(app);
      await me(token).expect(200);
      await prisma.membership.deleteMany({ where: { userId, merchantId } });

      await me(token).expect(401);
      expect((await sessionRow(token)).revokedAt).not.toBeNull();
    });
  });

  describe('cleanup', () => {
    it('deletes sessions that ended more than 30 days ago and keeps the rest', async () => {
      const { token, email } = await signup(app);
      const revokedOld = await login(email);
      const expiredOld = await login(email);
      const revokedRecent = await login(email);
      const day = 24 * HOUR;

      await prisma.session.update({
        where: { tokenHash: sha256Hex(revokedOld) },
        data: { revokedAt: new Date(Date.now() - 31 * day) },
      });
      await prisma.session.update({
        where: { tokenHash: sha256Hex(expiredOld) },
        data: { expiresAt: new Date(Date.now() - 31 * day) },
      });
      await prisma.session.update({
        where: { tokenHash: sha256Hex(revokedRecent) },
        data: { revokedAt: new Date(Date.now() - day) },
      });

      const { SessionService } = await import('../src/auth/session.service');
      const deleted = await app.get(SessionService).deleteOldSessions();
      expect(deleted).toBe(2);
      expect(await prisma.session.count()).toBe(2);
      await me(token).expect(200);
    });
  });
});
