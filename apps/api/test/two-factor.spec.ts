import type { INestApplication } from '@nestjs/common';
import { generate } from 'otplib';
import request from 'supertest';
import { sha256Hex } from '../src/common/crypto';
import type { PrismaService } from '../src/prisma/prisma.service';
import { approve, createApp, resetDatabase, signup } from './helpers';

const PASSWORD = 'correct-horse-battery';
const STEP = 30;
const MINUTE = 60 * 1000;

describe('Two-factor authentication', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  beforeAll(async () => ({ app, prisma } = await createApp()));
  afterAll(async () => app.close());
  beforeEach(async () => resetDatabase(prisma));

  const http = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  /** The code for the current 30 s step (offset 0) or a neighbouring one. */
  const codeAt = (secret: string, offsetSteps = 0) =>
    generate({ secret, epoch: Math.floor(Date.now() / 1000) + offsetSteps * STEP });
  const wrongCode = (right: string) => (right === '000000' ? '111111' : '000000');

  async function startSetup(token: string) {
    const res = await http().post('/v1/auth/2fa/setup').set(auth(token)).expect(200);
    return res.body as { secret: string; otpauth_uri: string };
  }

  /** Signs up, turns 2FA on, and returns what a test needs. Codes of the current step are already spent. */
  async function userWith2fa() {
    const user = await signup(app);
    const { secret } = await startSetup(user.token);
    const confirm = await http()
      .post('/v1/auth/2fa/confirm')
      .set(auth(user.token))
      .send({ code: await codeAt(secret) })
      .expect(200);
    return { ...user, secret, recoveryCodes: confirm.body.recovery_codes as string[] };
  }

  const startLogin = async (email: string) => {
    const res = await http().post('/v1/auth/login').send({ email, password: PASSWORD }).expect(200);
    return res.body as { requires_two_factor: true; challenge_token: string; access_token?: string };
  };
  const challenge = (challengeToken: string, code: string) =>
    http().post('/v1/auth/2fa/challenge').send({ challenge_token: challengeToken, code });
  /** Lets the next TOTP code be used again (a real user waits for the next 30 s). */
  const forgetLastStep = (userId: string) =>
    prisma.user.update({ where: { id: userId }, data: { totpLastStep: null } });

  describe('setup and confirm', () => {
    it('starts with a secret and an otpauth URI, keeps it pending and encrypted, and does not turn 2FA on', async () => {
      const { token, email, userId } = await signup(app);
      const { secret, otpauth_uri: uri } = await startSetup(token);

      expect(secret).toMatch(/^[A-Z2-7]{16,}$/);
      expect(uri).toMatch(/^otpauth:\/\/totp\//);
      expect(uri).toContain(`secret=${secret}`);
      expect(uri).toContain('issuer=SmartUPI');
      expect(uri).toContain(encodeURIComponent(email));

      const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
      expect(user.totpPendingSecretEnc).toMatch(/^v1:/);
      expect(user.totpPendingSecretEnc).not.toContain(secret);
      expect(user.totpSecretEnc).toBeNull();
      expect(user.totpEnabledAt).toBeNull();

      // Login still gives a session, since nothing is confirmed yet.
      const login = await http().post('/v1/auth/login').send({ email, password: PASSWORD }).expect(200);
      expect(login.body.access_token).toBeDefined();
    });

    it('rejects a wrong code and a code before setup, then confirms with the right one and shows 10 recovery codes', async () => {
      const { token, userId } = await signup(app);
      await http().post('/v1/auth/2fa/confirm').set(auth(token)).send({ code: '123456' }).expect(422);

      const { secret } = await startSetup(token);
      await http()
        .post('/v1/auth/2fa/confirm')
        .set(auth(token))
        .send({ code: wrongCode(await codeAt(secret)) })
        .expect(422);
      await http().post('/v1/auth/2fa/confirm').set(auth(token)).send({ code: 'abcdef' }).expect(400);

      const res = await http()
        .post('/v1/auth/2fa/confirm')
        .set(auth(token))
        .send({ code: await codeAt(secret) })
        .expect(200);
      expect(res.body.recovery_codes).toHaveLength(10);
      for (const code of res.body.recovery_codes as string[])
        expect(code).toMatch(/^[A-HJ-NP-Z2-9]{5}-[A-HJ-NP-Z2-9]{5}$/);
      expect(new Set(res.body.recovery_codes).size).toBe(10);

      const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
      expect(user.totpEnabledAt).not.toBeNull();
      expect(user.totpPendingSecretEnc).toBeNull();
      expect(user.totpSecretEnc).toMatch(/^v1:/);
      expect(user.totpSecretEnc).not.toContain(secret);
    });

    it('stores recovery codes only as SHA-256 hashes, and never shows them again', async () => {
      const { token, userId, recoveryCodes } = await userWith2fa();
      const rows = await prisma.recoveryCode.findMany({ where: { userId } });
      expect(rows).toHaveLength(10);
      const stored = JSON.stringify(rows);
      for (const code of recoveryCodes) {
        expect(stored).not.toContain(code);
        expect(stored).not.toContain(code.replace('-', ''));
        expect(rows.map((r) => r.codeHash)).toContain(sha256Hex(code.replace('-', '')));
      }

      const status = await http().get('/v1/auth/2fa').set(auth(token)).expect(200);
      expect(status.body).toEqual({ enabled: true, recovery_codes_remaining: 10 });
      const me = await http().get('/v1/auth/me').set(auth(token)).expect(200);
      expect(me.body.user.two_factor_enabled).toBe(true);
      expect(JSON.stringify([status.body, me.body])).not.toContain(recoveryCodes[0]);
    });

    it('refuses a second setup while 2FA is on', async () => {
      const { token } = await userWith2fa();
      await http().post('/v1/auth/2fa/setup').set(auth(token)).expect(409);
    });

    it('signs out the other devices but keeps and verifies the current session', async () => {
      const { token, email } = await signup(app);
      const other = (await http().post('/v1/auth/login').send({ email, password: PASSWORD }).expect(200)).body
        .access_token as string;
      const { secret } = await startSetup(token);
      await http()
        .post('/v1/auth/2fa/confirm')
        .set(auth(token))
        .send({ code: await codeAt(secret) })
        .expect(200);

      await http().get('/v1/auth/me').set(auth(other)).expect(401);
      await http().get('/v1/auth/me').set(auth(token)).expect(200);
      const session = await prisma.session.findUniqueOrThrow({ where: { tokenHash: sha256Hex(token) } });
      expect(session.twoFactorVerified).toBe(true);
    });
  });

  describe('login challenge', () => {
    it('gives a challenge, not a session, after the right password; a wrong password still gives the usual 401', async () => {
      const { email } = await userWith2fa();
      const res = await startLogin(email);
      expect(res.requires_two_factor).toBe(true);
      expect(res.challenge_token).toHaveLength(43);
      expect(res.access_token).toBeUndefined();

      const wrong = await http().post('/v1/auth/login').send({ email, password: 'nope-nope-nope' }).expect(401);
      const unknown = await http()
        .post('/v1/auth/login')
        .send({ email: 'ghost@shop.test', password: 'nope' })
        .expect(401);
      expect(wrong.body.message).toBe(unknown.body.message);
    });

    it('exchanges the challenge and a TOTP code for a verified session', async () => {
      const { email, secret } = await userWith2fa();
      const { challenge_token } = await startLogin(email);

      const res = await challenge(challenge_token, await codeAt(secret, 1)).expect(200);
      expect(res.body).toMatchObject({ token_type: 'Bearer' });
      await http().get('/v1/auth/me').set(auth(res.body.access_token)).expect(200);

      const session = await prisma.session.findUniqueOrThrow({
        where: { tokenHash: sha256Hex(res.body.access_token) },
      });
      expect(session.twoFactorVerified).toBe(true);
    });

    it('stores only the hash of the challenge token', async () => {
      const { email } = await userWith2fa();
      const { challenge_token } = await startLogin(email);
      const rows = await prisma.twoFactorChallenge.findMany();
      expect(JSON.stringify(rows)).not.toContain(challenge_token);
      expect(rows[0].tokenHash).toBe(sha256Hex(challenge_token));
    });

    it('refuses a wrong code, an unknown challenge, an expired challenge and a reused challenge', async () => {
      const { email, secret, userId } = await userWith2fa();

      const first = await startLogin(email);
      await challenge(first.challenge_token, wrongCode(await codeAt(secret, 1))).expect(401);
      await challenge('x'.repeat(43), await codeAt(secret, 1)).expect(401);

      await prisma.twoFactorChallenge.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
      await challenge(first.challenge_token, await codeAt(secret, 1)).expect(401);

      const second = await startLogin(email);
      await challenge(second.challenge_token, await codeAt(secret, 1)).expect(200);
      await forgetLastStep(userId);
      await challenge(second.challenge_token, await codeAt(secret, 1)).expect(401); // already spent
    });

    it('uses a 5 minute challenge', async () => {
      const { email } = await userWith2fa();
      await startLogin(email);
      const row = await prisma.twoFactorChallenge.findFirstOrThrow();
      expect((row.expiresAt.getTime() - row.createdAt.getTime()) / MINUTE).toBeCloseTo(5, 0);
    });

    it('lets only one of two parallel uses of a challenge succeed', async () => {
      const { email, secret, recoveryCodes } = await userWith2fa();
      const { challenge_token } = await startLogin(email);

      const results = await Promise.all([
        challenge(challenge_token, recoveryCodes[0]),
        challenge(challenge_token, await codeAt(secret, 1)),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 401]);
    });
  });

  describe('replay protection', () => {
    it('accepts a TOTP code once: the same code cannot start a second session', async () => {
      const { email, secret } = await userWith2fa();
      const code = await codeAt(secret, 1);

      await challenge((await startLogin(email)).challenge_token, code).expect(200);
      await challenge((await startLogin(email)).challenge_token, code).expect(401);
    });

    it('does not accept the code that was used to confirm setup', async () => {
      const { email, secret } = await userWith2fa();
      await challenge((await startLogin(email)).challenge_token, await codeAt(secret)).expect(401);
    });

    it('accepts each recovery code once, in any case and with or without the dash', async () => {
      const { email, recoveryCodes, userId } = await userWith2fa();
      const [a, b, c] = recoveryCodes;

      await challenge((await startLogin(email)).challenge_token, a).expect(200);
      await challenge((await startLogin(email)).challenge_token, a).expect(401); // replay
      await challenge((await startLogin(email)).challenge_token, b.toLowerCase().replace('-', '')).expect(200);
      await challenge((await startLogin(email)).challenge_token, ` ${c.toLowerCase()} `).expect(200);

      expect(await prisma.recoveryCode.count({ where: { userId, usedAt: null } })).toBe(7);
    });

    it('refuses things that only look like a recovery code', async () => {
      const { email } = await userWith2fa();
      const { challenge_token } = await startLogin(email);
      for (const bad of ['ABCDE-FGHJK', 'AAAAA-0OOOO', 'x'.repeat(20)]) {
        await challenge(challenge_token, bad).expect(401);
      }
      await challenge(challenge_token, 'short').expect(400); // too short to be either kind of code: rejected as input
    });

    it('does not burn a recovery code when a parallel request already won the same challenge', async () => {
      const { email, recoveryCodes, userId } = await userWith2fa();
      const { challenge_token } = await startLogin(email);

      const results = await Promise.all([
        challenge(challenge_token, recoveryCodes[1]),
        challenge(challenge_token, recoveryCodes[2]),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 401]);
      // Only the winner's code is spent; the loser's request was undone, not half applied.
      expect(await prisma.recoveryCode.count({ where: { userId, usedAt: null } })).toBe(9);
      expect((await prisma.user.findUniqueOrThrow({ where: { id: userId } })).totpFailCount).toBe(0);
    });

    it('lets only one of two parallel uses of the same recovery code win', async () => {
      const { email, recoveryCodes } = await userWith2fa();
      const one = (await startLogin(email)).challenge_token;
      const two = (await startLogin(email)).challenge_token;

      const results = await Promise.all([challenge(one, recoveryCodes[3]), challenge(two, recoveryCodes[3])]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 401]);
    });
  });

  describe('wrong code limit (5 per 15 minutes per user)', () => {
    it('locks after 5 wrong codes, even for the right code, until the window passes', async () => {
      const { email, secret, userId } = await userWith2fa();
      const { challenge_token } = await startLogin(email);
      const right = await codeAt(secret, 1);

      for (let i = 0; i < 5; i++) await challenge(challenge_token, wrongCode(right)).expect(401);
      const locked = await challenge(challenge_token, right).expect(429);
      expect(locked.body.message).toMatch(/too many/i);
      expect((await prisma.user.findUniqueOrThrow({ where: { id: userId } })).totpFailCount).toBe(5);

      // The limit is per user, so a fresh challenge is locked too.
      await challenge((await startLogin(email)).challenge_token, right).expect(429);

      await prisma.user.update({
        where: { id: userId },
        data: { totpFailWindowStart: new Date(Date.now() - 16 * MINUTE) },
      });
      await challenge((await startLogin(email)).challenge_token, right).expect(200);
      const after = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
      expect(after.totpFailCount).toBe(0);
      expect(after.totpFailWindowStart).toBeNull();
    });

    it('counts parallel guesses one by one: exactly 5 are answered, the rest are locked out', async () => {
      const { email, secret } = await userWith2fa();
      const { challenge_token } = await startLogin(email);
      const bad = wrongCode(await codeAt(secret, 1));

      const results = await Promise.all(Array.from({ length: 10 }, () => challenge(challenge_token, bad)));
      const statuses = results.map((r) => r.status);
      expect(statuses.filter((s) => s === 401)).toHaveLength(5);
      expect(statuses.filter((s) => s === 429)).toHaveLength(5);
    });

    it('resets the count after a correct code', async () => {
      const { email, secret, userId } = await userWith2fa();
      const { challenge_token } = await startLogin(email);
      const right = await codeAt(secret, 1);

      for (let i = 0; i < 4; i++) await challenge(challenge_token, wrongCode(right)).expect(401);
      await challenge(challenge_token, right).expect(200);
      expect((await prisma.user.findUniqueOrThrow({ where: { id: userId } })).totpFailCount).toBe(0);
    });

    it('also locks confirm and disable, since they share the same limit', async () => {
      const { token, secret, userId } = await userWith2fa();
      await prisma.user.update({ where: { id: userId }, data: { totpFailCount: 5, totpFailWindowStart: new Date() } });

      await http()
        .post('/v1/auth/2fa/disable')
        .set(auth(token))
        .send({ password: PASSWORD, code: await codeAt(secret, 1) })
        .expect(429);

      const fresh = await signup(app);
      const { secret: freshSecret } = await startSetup(fresh.token);
      await prisma.user.update({
        where: { id: fresh.userId },
        data: { totpFailCount: 5, totpFailWindowStart: new Date() },
      });
      await http()
        .post('/v1/auth/2fa/confirm')
        .set(auth(fresh.token))
        .send({ code: await codeAt(freshSecret) })
        .expect(429);
    });

    it('does not let one user’s wrong codes lock another user', async () => {
      const a = await userWith2fa();
      const b = await userWith2fa();
      const { challenge_token } = await startLogin(a.email);
      for (let i = 0; i < 5; i++) await challenge(challenge_token, wrongCode('x')).expect(401);

      await challenge((await startLogin(b.email)).challenge_token, await codeAt(b.secret, 1)).expect(200);
    });
  });

  describe('turning 2FA off', () => {
    const disable = (token: string, body: Record<string, unknown>) =>
      http().post('/v1/auth/2fa/disable').set(auth(token)).send(body);

    it('needs both the password and a current code', async () => {
      const { token, secret, userId } = await userWith2fa();
      await forgetLastStep(userId);
      const code = await codeAt(secret);

      await disable(token, { password: 'wrong-password', code }).expect(401);
      await disable(token, { password: PASSWORD, code: wrongCode(code) }).expect(422);
      expect((await http().get('/v1/auth/2fa').set(auth(token))).body.enabled).toBe(true);

      await disable(token, { password: PASSWORD, code }).expect(204);
      expect((await http().get('/v1/auth/2fa').set(auth(token))).body).toEqual({
        enabled: false,
        recovery_codes_remaining: 0,
      });
    });

    it('removes the secret and recovery codes, and login gives a plain session again', async () => {
      const { token, email, userId, recoveryCodes } = await userWith2fa();
      await disable(token, { password: PASSWORD, code: recoveryCodes[0] }).expect(204);

      const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
      expect(user).toMatchObject({ totpSecretEnc: null, totpEnabledAt: null, totpLastStep: null });
      expect(await prisma.recoveryCode.count({ where: { userId } })).toBe(0);

      const login = await http().post('/v1/auth/login').send({ email, password: PASSWORD }).expect(200);
      expect(login.body.access_token).toBeDefined();
      expect(login.body.requires_two_factor).toBeUndefined();
    });

    it('shares the password limit with password changes across parallel requests', async () => {
      const { token, userId, email, recoveryCodes } = await userWith2fa();
      const change = (current_password: string) =>
        http()
          .post('/v1/auth/change-password')
          .set(auth(token))
          .send({ current_password, new_password: 'a-brand-new-password' });
      const code = recoveryCodes[0];
      for (let round = 0; round < 5; round++) {
        await Promise.all([
          change('wrong-password').expect(401),
          disable(token, { password: 'wrong-password', code }).expect(401),
        ]);
      }

      await change(PASSWORD).expect(401);
      await disable(token, { password: PASSWORD, code }).expect(401);
      expect(await prisma.user.findUniqueOrThrow({ where: { id: userId } })).toMatchObject({
        passwordCheckFailCount: 10,
        loginFailCount: 0,
        totpFailCount: 0,
      });
      expect(await prisma.recoveryCode.count({ where: { userId, usedAt: null } })).toBe(10);
      await startLogin(email);
      await disable(token, { password: PASSWORD, code }).expect(401);

      await prisma.user.update({
        where: { id: userId },
        data: { passwordCheckWindowStart: new Date(Date.now() - 15 * MINUTE - 1000) },
      });
      await disable(token, { password: PASSWORD, code }).expect(204);
      expect(await prisma.user.findUniqueOrThrow({ where: { id: userId } })).toMatchObject({
        passwordCheckFailCount: 0,
        passwordCheckWindowStart: null,
      });
    });

    it('refuses when 2FA is not on, and without a session', async () => {
      const { token } = await signup(app);
      await disable(token, { password: PASSWORD, code: '123456' }).expect(409);
      await http().post('/v1/auth/2fa/disable').send({ password: PASSWORD, code: '123456' }).expect(401);
    });
  });

  describe('platform admins', () => {
    const suspend = (token: string, merchantId: string) =>
      http().post(`/v1/admin/merchants/${merchantId}/suspend`).set(auth(token)).send({ reason: 'test' });

    it('are blocked from admin routes until 2FA is on, with a code the web app can act on', async () => {
      const merchant = await signup(app);
      const admin = await signup(app);
      await prisma.user.update({ where: { id: admin.userId }, data: { isAdmin: true } });

      const blocked = await suspend(admin.token, merchant.merchantId).expect(403);
      expect(blocked.body).toMatchObject({ code: 'two_factor_required', statusCode: 403 });
      expect((await prisma.merchant.findUniqueOrThrow({ where: { id: merchant.merchantId } })).status).not.toBe(
        'SUSPENDED',
      );

      const { secret } = await startSetup(admin.token);
      await http()
        .post('/v1/auth/2fa/confirm')
        .set(auth(admin.token))
        .send({ code: await codeAt(secret) })
        .expect(200);
      await suspend(admin.token, merchant.merchantId).expect(200);
    });

    it('can use admin routes after logging in with a code', async () => {
      const merchant = await signup(app);
      const admin = await userWith2fa();
      await prisma.user.update({ where: { id: admin.userId }, data: { isAdmin: true } });

      const { challenge_token } = await startLogin(admin.email);
      const session = await challenge(challenge_token, await codeAt(admin.secret, 1)).expect(200);
      await suspend(session.body.access_token, merchant.merchantId).expect(200);
    });

    it('are blocked in a session that was not opened with a code, even if 2FA is on', async () => {
      const merchant = await signup(app);
      const admin = await userWith2fa();
      await prisma.user.update({ where: { id: admin.userId }, data: { isAdmin: true } });
      await prisma.session.updateMany({ where: { userId: admin.userId }, data: { twoFactorVerified: false } });

      const res = await suspend(admin.token, merchant.merchantId).expect(403);
      expect(res.body.code).toBe('two_factor_required');
    });

    it('lose admin access when they turn 2FA off', async () => {
      const merchant = await signup(app);
      const admin = await userWith2fa();
      await prisma.user.update({ where: { id: admin.userId }, data: { isAdmin: true } });
      await http()
        .post('/v1/auth/2fa/disable')
        .set(auth(admin.token))
        .send({ password: PASSWORD, code: admin.recoveryCodes[0] })
        .expect(204);

      const res = await suspend(admin.token, merchant.merchantId).expect(403);
      expect(res.body.code).toBe('two_factor_required');
    });

    it('do not get the 2FA hint when they are not admins at all', async () => {
      const merchant = await signup(app);
      const user = await userWith2fa();
      await approve(prisma, merchant.merchantId);
      const res = await suspend(user.token, merchant.merchantId).expect(403);
      expect(res.body.code).toBeUndefined();
    });
  });
});
