import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { sha256Hex } from '../src/common/crypto';
import type { PrismaService } from '../src/prisma/prisma.service';
import { captureOutput, countEmails, createApp, createKey, getEmail, resetDatabase, signup } from './helpers';

const PASSWORD = 'correct-horse-battery';
const NEW_PASSWORD = 'a-brand-new-password';
const MINUTE = 60 * 1000;

describe('Email verification and password reset', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  beforeAll(async () => ({ app, prisma } = await createApp()));
  afterAll(async () => app.close());
  beforeEach(async () => resetDatabase(prisma));

  const http = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const verify = (token: string) => http().post('/v1/auth/verify-email').send({ token });
  const reset = (token: string, newPassword = NEW_PASSWORD) =>
    http().post('/v1/auth/reset-password').send({ token, new_password: newPassword });
  const isVerified = async (email: string) =>
    (await prisma.user.findUniqueOrThrow({ where: { email } })).emailVerified !== null;

  describe('verification', () => {
    it('sends a real email through Mailpit at signup, with a link and no secret other than the token', async () => {
      const { email } = await signup(app);
      const mail = await getEmail(email, 'Verify');

      expect(mail.subject).toBe('Verify your email address');
      expect(mail.link).toMatch(/^https:\/\/pay\.test\/verify-email\?token=[\w-]{43}$/);
      expect(mail.html).toContain(mail.link);
      expect(mail.text).not.toContain(PASSWORD);
      expect(await isVerified(email)).toBe(false);
    });

    it('stores only the SHA-256 of the token and gives the owner a 24 hour link', async () => {
      const { email, userId } = await signup(app);
      const { token } = await getEmail(email, 'Verify');

      const row = await prisma.emailToken.findFirstOrThrow({ where: { userId } });
      expect(row.tokenHash).toBe(sha256Hex(token));
      expect(JSON.stringify(row)).not.toContain(token);
      const hours = (row.expiresAt.getTime() - row.createdAt.getTime()) / (60 * MINUTE);
      expect(hours).toBeCloseTo(24, 0);
    });

    it('verifies the email once; the same link then fails', async () => {
      const { email, token: session } = await signup(app);
      const { token } = await getEmail(email, 'Verify');

      await verify(token).expect(204);
      expect(await isVerified(email)).toBe(true);
      const me = await http().get('/v1/auth/me').set(auth(session)).expect(200);
      expect(me.body.user.email_verified).toBe(true);

      await verify(token).expect(400);
    });

    it('lets only one of two parallel uses succeed', async () => {
      const { email } = await signup(app);
      const { token } = await getEmail(email, 'Verify');

      const results = await Promise.all([verify(token), verify(token), verify(token)]);
      expect(results.map((r) => r.status).sort()).toEqual([204, 400, 400]);
    });

    it('rejects an expired, unknown or wrong-kind token with the same generic 400', async () => {
      const { email, userId } = await signup(app);
      const { token } = await getEmail(email, 'Verify');

      await prisma.emailToken.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
      const expired = await verify(token).expect(400);
      const unknown = await verify('x'.repeat(43)).expect(400);
      expect(expired.body.message).toBe(unknown.body.message);
      expect(await isVerified(email)).toBe(false);

      // A password-reset token cannot verify an email.
      await http().post('/v1/auth/forgot-password').send({ email }).expect(204);
      const resetMail = await getEmail(email, 'Reset');
      await verify(resetMail.token).expect(400);
      // The wrong-kind attempt did not spend the reset token.
      expect(await prisma.emailToken.count({ where: { userId, purpose: 'PASSWORD_RESET', usedAt: null } })).toBe(1);
    });

    it('resend needs a session, waits a minute between emails, and ends the older link', async () => {
      const { email, token: session } = await signup(app);
      const first = await getEmail(email, 'Verify');
      await http().post('/v1/auth/resend-verification').expect(401);

      await http().post('/v1/auth/resend-verification').set(auth(session)).expect(429);
      expect(await countEmails(email)).toBe(1);

      await prisma.emailToken.updateMany({ data: { createdAt: new Date(Date.now() - 2 * MINUTE) } });
      await http().post('/v1/auth/resend-verification').set(auth(session)).expect(204);
      expect(await countEmails(email)).toBe(2);

      await verify(first.token).expect(400); // replaced by the newer link
    });

    it('resend does nothing for an already verified user', async () => {
      const { email, token: session, userId } = await signup(app);
      await prisma.user.update({ where: { id: userId }, data: { emailVerified: new Date() } });
      await http().post('/v1/auth/resend-verification').set(auth(session)).expect(204);
      expect(await countEmails(email)).toBe(1); // only the signup email
    });

    it('does not fail signup when the mail server is unreachable, and never logs the token', async () => {
      const { EmailService } = await import('../src/email/email.service');
      const sender = app.get(EmailService);
      // nodemailer's sendMail is overloaded, which jest cannot type; narrow it to what this test uses.
      const transport = sender['transport'] as unknown as { sendMail: () => Promise<unknown> };
      const spy = jest
        .spyOn(transport, 'sendMail')
        .mockRejectedValueOnce(
          Object.assign(new Error('connect ECONNREFUSED secret-token-123'), { code: 'ECONNREFUSED' }),
        );
      const output = captureOutput();
      try {
        const res = await http()
          .post('/v1/auth/signup')
          .send({ name: 'Owner', business_name: 'Shop', email: 'mailfail@shop.test', password: PASSWORD });
        expect(res.status).toBe(201);
        expect(output.text()).toContain('Could not send email');
        expect(output.text()).not.toContain('secret-token-123');
      } finally {
        output.restore();
        spy.mockRestore();
      }
    });
  });

  describe('the verified-owner rule', () => {
    it('blocks live keys until an owner has verified, but not sandbox keys', async () => {
      const { token, merchantId, email } = await signup(app);
      await prisma.merchant.update({ where: { id: merchantId }, data: { status: 'ACTIVE' } });

      await createKey(app, token, 'sandbox');
      const blocked = await http()
        .post('/v1/merchant/api-keys')
        .set(auth(token))
        .send({ environment: 'live' })
        .expect(403);
      expect(blocked.body.message).toMatch(/verify your email/i);

      await verify((await getEmail(email, 'Verify')).token).expect(204);
      await createKey(app, token, 'live');
    });

    it('counts any verified owner, and ignores a verified non-owner', async () => {
      const { token, merchantId } = await signup(app);
      await prisma.merchant.update({ where: { id: merchantId }, data: { status: 'ACTIVE' } });
      const dev = await signup(app);
      await prisma.user.update({ where: { id: dev.userId }, data: { emailVerified: new Date() } });
      await prisma.membership.create({ data: { merchantId, userId: dev.userId, role: 'DEVELOPER' } });

      await http().post('/v1/merchant/api-keys').set(auth(token)).send({ environment: 'live' }).expect(403);

      const second = await signup(app);
      await prisma.user.update({ where: { id: second.userId }, data: { emailVerified: new Date() } });
      await prisma.membership.create({ data: { merchantId, userId: second.userId, role: 'OWNER' } });
      await http().post('/v1/merchant/api-keys').set(auth(token)).send({ environment: 'live' }).expect(201);
    });
  });

  describe('password reset', () => {
    it('clears both password-check locks, so the owner can use the new password', async () => {
      const { email } = await signup(app);
      const now = new Date();
      await prisma.user.update({
        where: { email },
        data: {
          loginFailCount: 50,
          loginFailWindowStart: now,
          passwordCheckFailCount: 10,
          passwordCheckWindowStart: now,
        },
      });
      await http().post('/v1/auth/forgot-password').send({ email }).expect(204);
      await reset((await getEmail(email, 'Reset')).token).expect(204);
      await http().post('/v1/auth/login').send({ email, password: NEW_PASSWORD }).expect(200);
      expect(await prisma.user.findUniqueOrThrow({ where: { email } })).toMatchObject({
        passwordCheckFailCount: 0,
        passwordCheckWindowStart: null,
      });
    });

    it('answers 204 for an unknown email, sends nothing, and gives the same body as for a known one', async () => {
      const { email } = await signup(app);
      const known = await http().post('/v1/auth/forgot-password').send({ email }).expect(204);
      const unknown = await http().post('/v1/auth/forgot-password').send({ email: 'ghost@shop.test' }).expect(204);

      expect(unknown.body).toEqual(known.body);
      expect(unknown.headers['content-length'] ?? '0').toBe(known.headers['content-length'] ?? '0');
      await getEmail(email, 'Reset');
      expect(await countEmails('ghost@shop.test')).toBe(0);
      expect(await prisma.emailToken.count({ where: { purpose: 'PASSWORD_RESET' } })).toBe(1);
    });

    it('rejects a malformed email with 400 like any other body error, not by account', async () => {
      await http().post('/v1/auth/forgot-password').send({ email: 'not-an-email' }).expect(400);
    });

    it('sends one reset email a minute per user, silently', async () => {
      const { email } = await signup(app);
      await http().post('/v1/auth/forgot-password').send({ email }).expect(204);
      await getEmail(email, 'Reset');
      await http().post('/v1/auth/forgot-password').send({ email }).expect(204);
      await http().post('/v1/auth/forgot-password').send({ email }).expect(204);

      const resets = await prisma.emailToken.count({ where: { purpose: 'PASSWORD_RESET' } });
      expect(resets).toBe(1);
    });

    it('sets the password through the emailed link, ends ALL sessions, and the link works once', async () => {
      const { email, token: session } = await signup(app);
      const other = (await http().post('/v1/auth/login').send({ email, password: PASSWORD }).expect(200)).body
        .access_token as string;
      await http().post('/v1/auth/forgot-password').send({ email }).expect(204);
      const mail = await getEmail(email, 'Reset');
      expect(mail.link).toMatch(/^https:\/\/pay\.test\/reset-password\?token=/);

      await reset(mail.token).expect(204);
      await http().get('/v1/auth/me').set(auth(session)).expect(401);
      await http().get('/v1/auth/me').set(auth(other)).expect(401);
      await http().post('/v1/auth/login').send({ email, password: PASSWORD }).expect(401);
      await http().post('/v1/auth/login').send({ email, password: NEW_PASSWORD }).expect(200);

      await reset(mail.token, 'yet-another-password').expect(400);
      await http().post('/v1/auth/login').send({ email, password: 'yet-another-password' }).expect(401);
    });

    it('keeps an earlier reset link working when another is requested, so nobody can cancel the owner’s link', async () => {
      const { email } = await signup(app);
      await http().post('/v1/auth/forgot-password').send({ email }).expect(204);
      const first = await getEmail(email, 'Reset');

      await prisma.emailToken.updateMany({ data: { createdAt: new Date(Date.now() - 2 * MINUTE) } });
      await http().post('/v1/auth/forgot-password').send({ email }).expect(204);
      await expect(prisma.emailToken.count({ where: { purpose: 'PASSWORD_RESET', usedAt: null } })).resolves.toBe(2);

      await reset(first.token).expect(204);
      // A successful reset ends every other link too.
      expect(await prisma.emailToken.count({ where: { purpose: 'PASSWORD_RESET', usedAt: null } })).toBe(0);
    });

    it('lets only one of two parallel resets succeed', async () => {
      const { email } = await signup(app);
      await http().post('/v1/auth/forgot-password').send({ email }).expect(204);
      const { token } = await getEmail(email, 'Reset');

      const results = await Promise.all([reset(token, 'first-new-password'), reset(token, 'second-new-password')]);
      expect(results.map((r) => r.status).sort()).toEqual([204, 400]);
    });

    it('uses a 30 minute link, and an expired one is refused', async () => {
      const { email, userId } = await signup(app);
      await http().post('/v1/auth/forgot-password').send({ email }).expect(204);
      const { token } = await getEmail(email, 'Reset');

      const row = await prisma.emailToken.findFirstOrThrow({ where: { userId, purpose: 'PASSWORD_RESET' } });
      expect((row.expiresAt.getTime() - row.createdAt.getTime()) / MINUTE).toBeCloseTo(30, 0);

      await prisma.emailToken.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
      await reset(token).expect(400);
      await http().post('/v1/auth/login').send({ email, password: PASSWORD }).expect(200);
    });

    it('checks the new password length and does not spend the token on a bad password', async () => {
      const { email } = await signup(app);
      await http().post('/v1/auth/forgot-password').send({ email }).expect(204);
      const { token } = await getEmail(email, 'Reset');

      await reset(token, 'short').expect(400);
      await reset(token).expect(204);
    });

    it('also confirms the email address, since the link proves the inbox', async () => {
      const { email } = await signup(app);
      expect(await isVerified(email)).toBe(false);
      await http().post('/v1/auth/forgot-password').send({ email }).expect(204);
      await reset((await getEmail(email, 'Reset')).token).expect(204);
      expect(await isVerified(email)).toBe(true);
    });

    it('never logs the reset token', async () => {
      const { email } = await signup(app);
      const output = captureOutput();
      try {
        await http().post('/v1/auth/forgot-password').send({ email }).expect(204);
        const { token } = await getEmail(email, 'Reset');
        await reset(token).expect(204);
        expect(output.text()).not.toContain(token);
      } finally {
        output.restore();
      }
    });
  });

  describe('cleanup', () => {
    it('forgets tokens that expired or were used more than a week ago', async () => {
      const { email, userId } = await signup(app);
      await getEmail(email, 'Verify');
      const old = new Date(Date.now() - 8 * 24 * 60 * MINUTE);
      await prisma.emailToken.createMany({
        data: [
          { userId, purpose: 'EMAIL_VERIFY', tokenHash: 'a'.repeat(64), expiresAt: old },
          {
            userId,
            purpose: 'PASSWORD_RESET',
            tokenHash: 'b'.repeat(64),
            expiresAt: new Date(Date.now() + MINUTE),
            usedAt: old,
          },
        ],
      });

      const { EmailTokensService } = await import('../src/auth/email-tokens.service');
      expect(await app.get(EmailTokensService).deleteOld()).toBe(2);
      expect(await prisma.emailToken.count()).toBe(1);
    });
  });
});
