import type { INestApplication } from '@nestjs/common';
import { setTimeout as delay } from 'node:timers/promises';
import request from 'supertest';
import { SessionService } from '../src/auth/session.service';
import { sha256Hex } from '../src/common/crypto';
import { PrismaService } from '../src/prisma/prisma.service';
import { countEmails, createApp, getEmail, resetDatabase, signup as signUpUnverified } from './helpers';

const PASSWORD = 'correct-horse-battery';
const DAY = 24 * 60 * 60 * 1000;

/** Inviting needs an owner with a verified email, so people in these specs are verified unless a test says otherwise. */
async function signup(app: INestApplication) {
  const user = await signUpUnverified(app);
  await app.get(PrismaService).user.update({ where: { id: user.userId }, data: { emailVerified: new Date() } });
  return user;
}

type Owner = Awaited<ReturnType<typeof signup>>;

describe('Teams', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  beforeAll(async () => ({ app, prisma } = await createApp()));
  afterAll(async () => app.close());
  beforeEach(async () => resetDatabase(prisma));

  const http = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const me = (token: string) => http().get('/v1/auth/me').set(auth(token));
  const invite = (token: string, email: string, role: string) =>
    http().post('/v1/merchant/team/invites').set(auth(token)).send({ email, role });
  const members = (token: string) => http().get('/v1/merchant/team/members').set(auth(token));
  const setRole = (token: string, userId: string, role: string) =>
    http().patch(`/v1/merchant/team/members/${userId}`).set(auth(token)).send({ role });
  const remove = (token: string, userId: string) =>
    http().delete(`/v1/merchant/team/members/${userId}`).set(auth(token));
  const leave = (token: string) => http().post('/v1/merchant/team/leave').set(auth(token));
  const accept = (body: Record<string, unknown>, token?: string) => {
    const req = http().post('/v1/auth/invites/accept').send(body);
    return token ? req.set(auth(token)) : req;
  };

  /** An existing user (with a merchant of their own) who is given a role in `owner`'s merchant and switched to it. */
  async function addMember(owner: Owner, role: 'OWNER' | 'DEVELOPER' | 'SUPPORT') {
    const user = await signup(app);
    await prisma.membership.create({ data: { merchantId: owner.merchantId, userId: user.userId, role } });
    await http()
      .post('/v1/auth/switch-merchant')
      .set(auth(user.token))
      .send({ merchant_id: owner.merchantId })
      .expect(200);
    return user;
  }

  /** Invites a brand-new person and accepts as them: the new user has exactly one merchant. */
  async function joinAsNewUser(owner: Owner, role: 'owner' | 'developer' | 'support', name = 'Newcomer') {
    const email = `new-${Math.random().toString(36).slice(2)}@team.test`;
    await invite(owner.token, email, role).expect(201);
    const { token } = await getEmail(email, 'invited');
    const res = await accept({ token, name, password: PASSWORD }).expect(200);
    const row = await prisma.user.findUniqueOrThrow({ where: { email } });
    return { email, userId: row.id, token: res.body.access_token as string, inviteToken: token };
  }

  const audit = (action: string) => prisma.auditLog.findMany({ where: { action }, orderBy: { createdAt: 'asc' } });

  describe('who may manage the team', () => {
    it('lets only owners use team endpoints, and anyone use leave', async () => {
      const owner = await signup(app);
      const dev = await addMember(owner, 'DEVELOPER');
      const support = await addMember(owner, 'SUPPORT');
      const target = await addMember(owner, 'SUPPORT');
      const inviteRes = await invite(owner.token, 'someone@team.test', 'support').expect(201);

      for (const who of [dev, support]) {
        await members(who.token).expect(403);
        await http().get('/v1/merchant/team/invites').set(auth(who.token)).expect(403);
        await invite(who.token, 'x@team.test', 'owner').expect(403);
        await http().delete(`/v1/merchant/team/invites/${inviteRes.body.id}`).set(auth(who.token)).expect(403);
        await setRole(who.token, target.userId, 'owner').expect(403);
        await remove(who.token, target.userId).expect(403);
      }
      await http().get('/v1/merchant/team/members').expect(401);
      await http().post('/v1/merchant/team/leave').expect(401);

      await leave(dev.token).expect(204); // not owner-only
      await members(owner.token).expect(200);
    });
  });

  describe('inviting', () => {
    it('stores the hash only, emails the link, lasts 7 days, and is audited', async () => {
      const owner = await signup(app);
      const res = await invite(owner.token, 'New.Person@Team.test', 'support').expect(201);
      expect(res.body).toMatchObject({ email: 'new.person@team.test', role: 'support', status: 'pending' });
      expect(JSON.stringify(res.body)).not.toMatch(/token/i);

      const mail = await getEmail('new.person@team.test', 'invited');
      expect(mail.link).toMatch(/^https:\/\/pay\.test\/invite\/[\w-]{43}$/);
      expect(mail.subject).toContain('Shop');
      expect(mail.text).toContain('support');

      const row = await prisma.merchantInvite.findFirstOrThrow();
      expect(row.tokenHash).toBe(sha256Hex(mail.token));
      expect(JSON.stringify(row)).not.toContain(mail.token);
      expect((row.expiresAt.getTime() - row.createdAt.getTime()) / DAY).toBeCloseTo(7, 0);

      const [log] = await audit('team.invite');
      expect(log).toMatchObject({ actorEmail: owner.email, targetType: 'merchant', targetId: owner.merchantId });
      expect(JSON.stringify(log.metadata)).not.toContain(mail.token);
    });

    it('refuses to send invitation emails for a merchant whose owners have not verified their email', async () => {
      const owner = await signUpUnverified(app);
      const res = await invite(owner.token, 'nobody@team.test', 'support').expect(403);
      expect(res.body.message).toMatch(/verify your email/i);
      expect(await prisma.merchantInvite.count()).toBe(0);
      expect(await countEmails('nobody@team.test')).toBe(0);

      await prisma.user.update({ where: { id: owner.userId }, data: { emailVerified: new Date() } });
      await invite(owner.token, 'nobody@team.test', 'support').expect(201);
    });

    it('escapes names in the HTML part of the email', async () => {
      const owner = await signup(app);
      await prisma.merchant.update({ where: { id: owner.merchantId }, data: { name: 'Chai <b>Point</b>' } });
      await invite(owner.token, 'esc@team.test', 'developer').expect(201);
      const mail = await getEmail('esc@team.test', 'invited');
      expect(mail.html).not.toContain('<b>Point</b>');
      expect(mail.html).toContain('&lt;b&gt;Point&lt;/b&gt;');
    });

    it('refuses someone who is already a member, a bad role, and a bad email', async () => {
      const owner = await signup(app);
      const dev = await addMember(owner, 'DEVELOPER');
      await invite(owner.token, dev.email, 'support').expect(409);
      await invite(owner.token, 'a@team.test', 'admin').expect(400);
      await invite(owner.token, 'not-an-email', 'support').expect(400);
    });

    it('re-inviting an email ends the older link, so only one invite is open', async () => {
      const owner = await signup(app);
      await invite(owner.token, 'again@team.test', 'support').expect(201);
      const first = await getEmail('again@team.test', 'invited');
      await invite(owner.token, 'again@team.test', 'developer').expect(201);
      expect(await prisma.merchantInvite.count({ where: { revokedAt: null, acceptedAt: null } })).toBe(1);

      await http().get(`/v1/auth/invites/${first.token}`).expect(404);
      const list = await http().get('/v1/merchant/team/invites').set(auth(owner.token)).expect(200);
      expect(list.body.data).toHaveLength(1);
      expect(list.body.data[0]).toMatchObject({ email: 'again@team.test', role: 'developer', status: 'pending' });
    });

    it('revokes an invite once; the link then stops working', async () => {
      const owner = await signup(app);
      const { body } = await invite(owner.token, 'gone@team.test', 'support').expect(201);
      const mail = await getEmail('gone@team.test', 'invited');

      await http().delete(`/v1/merchant/team/invites/${body.id}`).set(auth(owner.token)).expect(204);
      await http().delete(`/v1/merchant/team/invites/${body.id}`).set(auth(owner.token)).expect(404);
      await accept({ token: mail.token, name: 'X', password: PASSWORD }).expect(404);
      expect((await http().get('/v1/merchant/team/invites').set(auth(owner.token))).body.data).toHaveLength(0);
      expect(await audit('team.invite_revoke')).toHaveLength(1);
    });

    it('shows expired invites as expired in the list', async () => {
      const owner = await signup(app);
      await invite(owner.token, 'late@team.test', 'support').expect(201);
      await prisma.merchantInvite.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
      const list = await http().get('/v1/merchant/team/invites').set(auth(owner.token)).expect(200);
      expect(list.body.data[0].status).toBe('expired');
    });
  });

  describe('accepting as a new person', () => {
    it('previews the invite, creates a verified account, joins with the role, and starts a session there', async () => {
      const owner = await signup(app);
      await invite(owner.token, 'fresh@team.test', 'support').expect(201);
      const { token } = await getEmail('fresh@team.test', 'invited');

      const preview = await http().get(`/v1/auth/invites/${token}`).expect(200);
      expect(preview.body).toMatchObject({
        merchant_name: expect.stringContaining('Shop'),
        email: 'fresh@team.test',
        role: 'support',
        account_exists: false,
      });

      const res = await accept({ token, name: 'Fresh Face', password: PASSWORD }).expect(200);
      expect(res.body).toMatchObject({ role: 'support', merchant: { id: owner.merchantId }, token_type: 'Bearer' });

      const user = await prisma.user.findUniqueOrThrow({ where: { email: 'fresh@team.test' } });
      expect(user.emailVerified).not.toBeNull();
      expect(user.passwordHash).toMatch(/^\$argon2id\$/);
      expect(await prisma.membership.count({ where: { userId: user.id } })).toBe(1);

      const session = await me(res.body.access_token).expect(200);
      expect(session.body.merchant.id).toBe(owner.merchantId);
      expect(session.body.user.role).toBe('support');
      await http().post('/v1/auth/login').send({ email: 'fresh@team.test', password: PASSWORD }).expect(200);

      const [log] = await audit('team.invite_accept');
      expect(log).toMatchObject({ actorEmail: 'fresh@team.test', targetId: owner.merchantId });
    });

    it('works only once, and the preview dies with it', async () => {
      const owner = await signup(app);
      const joined = await joinAsNewUser(owner, 'developer');
      await accept({ token: joined.inviteToken, name: 'Again', password: PASSWORD }).expect(404);
      await http().get(`/v1/auth/invites/${joined.inviteToken}`).expect(404);
    });

    it('needs a name and a long enough password, and keeps the invite usable after a bad attempt', async () => {
      const owner = await signup(app);
      await invite(owner.token, 'careful@team.test', 'support').expect(201);
      const { token } = await getEmail('careful@team.test', 'invited');

      await accept({ token }).expect(400);
      await accept({ token, name: 'Only Name' }).expect(400);
      await accept({ token, name: 'N', password: 'short' }).expect(400);
      expect(await prisma.user.count({ where: { email: 'careful@team.test' } })).toBe(0);
      await accept({ token, name: 'Careful', password: PASSWORD }).expect(200);
    });

    it('refuses an expired, revoked, unknown or malformed token the same way', async () => {
      const owner = await signup(app);
      await invite(owner.token, 'exp@team.test', 'support').expect(201);
      const { token } = await getEmail('exp@team.test', 'invited');
      await prisma.merchantInvite.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });

      const expired = await http().get(`/v1/auth/invites/${token}`).expect(404);
      const unknown = await http()
        .get(`/v1/auth/invites/${'x'.repeat(43)}`)
        .expect(404);
      expect(expired.body.message).toBe(unknown.body.message);
      await accept({ token, name: 'Late', password: PASSWORD }).expect(404);
      await accept({ token: 'x'.repeat(43), name: 'Nobody', password: PASSWORD }).expect(404);
      await accept({ token: 'short', name: 'N', password: PASSWORD }).expect(400);
      expect(await prisma.user.count({ where: { email: 'exp@team.test' } })).toBe(0);
    });

    it('lets only one of two parallel accepts win, creating one account and one membership', async () => {
      const owner = await signup(app);
      await invite(owner.token, 'race@team.test', 'support').expect(201);
      const { token } = await getEmail('race@team.test', 'invited');

      const results = await Promise.all([
        accept({ token, name: 'One', password: 'first-long-password' }),
        accept({ token, name: 'Two', password: 'second-long-password' }),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 404]);
      expect(await prisma.user.count({ where: { email: 'race@team.test' } })).toBe(1);
      expect(await prisma.membership.count({ where: { merchantId: owner.merchantId } })).toBe(2);
    });

    it('an invited owner can manage the team', async () => {
      const owner = await signup(app);
      const second = await joinAsNewUser(owner, 'owner');
      await members(second.token).expect(200);
      await invite(second.token, 'third@team.test', 'support').expect(201);
    });
  });

  describe('accepting as an existing user', () => {
    it('tells an existing account to log in first, with a code the web app can act on', async () => {
      const owner = await signup(app);
      const person = await signup(app);
      await invite(owner.token, person.email, 'developer').expect(201);
      const { token } = await getEmail(person.email, 'invited');

      const preview = await http().get(`/v1/auth/invites/${token}`).expect(200);
      expect(preview.body.account_exists).toBe(true);
      const res = await accept({ token }).expect(409);
      expect(res.body.code).toBe('login_required');
      expect(await prisma.membership.count({ where: { userId: person.userId } })).toBe(1);
    });

    it('adds a second merchant to the account when signed in with the invited email', async () => {
      const owner = await signup(app);
      const person = await signup(app);
      await prisma.user.update({ where: { id: person.userId }, data: { emailVerified: null } });
      await invite(owner.token, person.email, 'developer').expect(201);
      const { token } = await getEmail(person.email, 'invited');

      const res = await accept({ token }, person.token).expect(200);
      expect(res.body).toMatchObject({ role: 'developer', merchant: { id: owner.merchantId } });
      expect(res.body.access_token).toBeUndefined(); // already signed in, so no new session

      const profile = await me(person.token).expect(200);
      expect(profile.body.memberships.map((m: { merchant_id: string }) => m.merchant_id)).toEqual(
        expect.arrayContaining([owner.merchantId, person.merchantId]),
      );
      expect(profile.body.merchant.id).toBe(person.merchantId); // switching is a separate, explicit step
      expect((await prisma.user.findUniqueOrThrow({ where: { id: person.userId } })).emailVerified).not.toBeNull();
      await accept({ token }, person.token).expect(404);
    });

    it('refuses a signed-in user whose email is different from the invited one', async () => {
      const owner = await signup(app);
      const stranger = await signup(app);
      await invite(owner.token, 'meant-for-someone-else@team.test', 'support').expect(201);
      const { token } = await getEmail('meant-for-someone-else@team.test', 'invited');

      await accept({ token }, stranger.token).expect(403);
      await accept({ token }, 'not-a-session').expect(401);
      expect(await prisma.membership.count({ where: { userId: stranger.userId } })).toBe(1);
      const preview = await http().get(`/v1/auth/invites/${token}`).expect(200); // still open
      expect(preview.body.role).toBe('support');
    });
  });

  describe('changing roles', () => {
    it('applies at once, is audited, and does nothing (and logs nothing) for the same role', async () => {
      const owner = await signup(app);
      const member = await addMember(owner, 'SUPPORT');
      await http().get('/v1/merchant/settings').set(auth(member.token)).expect(403);

      const res = await setRole(owner.token, member.userId, 'developer').expect(200);
      expect(res.body).toMatchObject({ user_id: member.userId, role: 'developer' });
      await http().get('/v1/merchant/settings').set(auth(member.token)).expect(200);

      await setRole(owner.token, member.userId, 'developer').expect(200);
      const logs = await audit('team.role_change');
      expect(logs).toHaveLength(1);
      expect(logs[0].metadata).toMatchObject({ user_id: member.userId, from: 'SUPPORT', to: 'DEVELOPER' });
    });

    it('404s for someone who is not a member, and 400s for a bad role or id', async () => {
      const owner = await signup(app);
      const outsider = await signup(app);
      await setRole(owner.token, outsider.userId, 'support').expect(404);
      await setRole(owner.token, '00000000-0000-4000-8000-000000000000', 'support').expect(404);
      await setRole(owner.token, outsider.userId, 'boss').expect(400);
      await http()
        .patch('/v1/merchant/team/members/not-a-uuid')
        .set(auth(owner.token))
        .send({ role: 'support' })
        .expect(400);
    });
  });

  describe('the last owner', () => {
    it('cannot demote, remove or leave themselves while alone', async () => {
      const owner = await signup(app);
      const msg = /at least one owner/i;
      expect((await setRole(owner.token, owner.userId, 'developer').expect(422)).body.message).toMatch(msg);
      expect((await remove(owner.token, owner.userId).expect(422)).body.message).toMatch(msg);
      expect((await leave(owner.token).expect(422)).body.message).toMatch(msg);

      const list = await members(owner.token).expect(200);
      expect(list.body.data).toHaveLength(1);
      expect(list.body.data[0]).toMatchObject({ role: 'owner', you: true });
      expect(await audit('team.leave')).toHaveLength(0);
    });

    it('can step down once another owner exists, and then becomes protected themselves', async () => {
      const owner = await signup(app);
      const second = await addMember(owner, 'OWNER');

      await setRole(owner.token, owner.userId, 'developer').expect(200);
      await setRole(second.token, second.userId, 'support').expect(422);
      await remove(second.token, second.userId).expect(422);
      await leave(second.token).expect(422);
    });

    it('lets an owner leave when another owner stays, and audits it as a leave', async () => {
      const owner = await signup(app);
      const second = await addMember(owner, 'OWNER');
      await leave(owner.token).expect(204);

      const [log] = await audit('team.leave');
      expect(log).toMatchObject({ actorEmail: owner.email, targetId: owner.merchantId });
      expect((await members(second.token)).body.data).toHaveLength(1);
    });

    it('treats an owner removing themselves as a leave', async () => {
      const owner = await signup(app);
      await addMember(owner, 'OWNER');
      await remove(owner.token, owner.userId).expect(204);
      expect(await audit('team.leave')).toHaveLength(1);
      expect(await audit('team.member_remove')).toHaveLength(0);
    });

    it('never ends with zero owners when two owners demote each other at once', async () => {
      const owner = await signup(app);
      const second = await addMember(owner, 'OWNER');

      const results = await Promise.all([
        setRole(owner.token, second.userId, 'support'),
        setRole(second.token, owner.userId, 'support'),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 422]);
      expect(await prisma.membership.count({ where: { merchantId: owner.merchantId, role: 'OWNER' } })).toBe(1);
    });

    it('never ends with zero owners when two owners leave at once', async () => {
      const owner = await signup(app);
      const second = await addMember(owner, 'OWNER');

      const results = await Promise.all([leave(owner.token), leave(second.token)]);
      expect(results.map((r) => r.status).sort()).toEqual([204, 422]);
      expect(await prisma.membership.count({ where: { merchantId: owner.merchantId, role: 'OWNER' } })).toBe(1);
    });
  });

  describe('removing members and sessions', () => {
    it('ends the sessions of a person who has no other merchant', async () => {
      const owner = await signup(app);
      const joined = await joinAsNewUser(owner, 'support');
      await me(joined.token).expect(200);

      await remove(owner.token, joined.userId).expect(204);
      await me(joined.token).expect(401);
      const session = await prisma.session.findFirstOrThrow({ where: { userId: joined.userId } });
      expect(session.revokedAt).not.toBeNull();
      expect(await prisma.membership.count({ where: { userId: joined.userId } })).toBe(0);
    });

    it('moves the sessions of a person with another merchant back to it, and leaves their other sessions alone', async () => {
      const owner = await signup(app);
      const member = await addMember(owner, 'DEVELOPER'); // active here, own merchant elsewhere
      const elsewhere = (
        await http().post('/v1/auth/login').send({ email: member.email, password: PASSWORD }).expect(200)
      ).body.access_token as string; // a second session, acting for their own merchant

      await remove(owner.token, member.userId).expect(204);

      const moved = await me(member.token).expect(200);
      expect(moved.body.merchant.id).toBe(member.merchantId);
      expect(moved.body.memberships).toHaveLength(1);
      await http().get('/v1/merchant/team/members').set(auth(member.token)).expect(200); // owner of their own now
      expect((await me(elsewhere).expect(200)).body.merchant.id).toBe(member.merchantId);
    });

    it('gives the removed person no access to this merchant, and audits the removal', async () => {
      const owner = await signup(app);
      const member = await addMember(owner, 'DEVELOPER');
      await http().get('/v1/merchant/settings').set(auth(member.token)).expect(200);
      await prisma.merchant.update({ where: { id: owner.merchantId }, data: { name: 'Secret Shop' } });

      await remove(owner.token, member.userId).expect(204);
      const settings = await http().get('/v1/merchant/settings').set(auth(member.token)).expect(200);
      expect(settings.body.id).not.toBe(owner.merchantId);
      expect(JSON.stringify(settings.body)).not.toContain('Secret Shop');

      const [log] = await audit('team.member_remove');
      expect(log.metadata).toMatchObject({ user_id: member.userId, email: member.email, role: 'DEVELOPER' });
      expect(log).toMatchObject({ actorEmail: owner.email, targetId: owner.merchantId });
    });

    it('lets a member leave on their own, which also moves their session', async () => {
      const owner = await signup(app);
      const member = await addMember(owner, 'SUPPORT');
      await leave(member.token).expect(204);
      expect((await me(member.token).expect(200)).body.merchant.id).toBe(member.merchantId);
      expect(await audit('team.leave')).toHaveLength(1);
      expect((await members(owner.token)).body.data).toHaveLength(1);
    });

    it('can leave a merchant while changing the password from another session', async () => {
      const owner = await signup(app);
      const member = await addMember(owner, 'SUPPORT');
      const login = await http().post('/v1/auth/login').send({ email: member.email, password: PASSWORD }).expect(200);
      const sessions = app.get(SessionService);
      const revokeOthers = sessions.revokeOthers.bind(sessions);
      let leaving: Promise<number> | undefined;
      const overlap = jest.spyOn(sessions, 'revokeOthers').mockImplementationOnce(async (userId, keepSessionId, tx) => {
        if (!tx) throw new Error('Expected session revocation in the password transaction.');
        const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        leaving = leave(member.token).then(({ status }) => status);

        // Let the leave request reach its lock on this user before revoking sessions.
        const deadline = Date.now() + 2_000;
        while (Date.now() < deadline) {
          const [{ waiting }] = await prisma.$queryRaw<{ waiting: boolean }[]>`
            SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE ${pid} = ANY(pg_blocking_pids(pid))) AS waiting`;
          if (waiting) return revokeOthers(userId, keepSessionId, tx);
          await delay(20);
        }
        throw new Error('The leave request did not reach the user lock.');
      });

      try {
        const changed = await http()
          .post('/v1/auth/change-password')
          .set(auth(login.body.access_token))
          .send({ current_password: PASSWORD, new_password: 'a-brand-new-password' });
        expect([changed.status, await leaving]).toEqual([204, 204]);
        await me(member.token).expect(401);
        expect(await audit('team.leave')).toHaveLength(1);
      } finally {
        overlap.mockRestore();
      }
    });
  });

  describe('tenant isolation', () => {
    it('shows only the active merchant’s members and invites', async () => {
      const a = await signup(app);
      const b = await signup(app);
      await invite(b.token, 'b-only@team.test', 'support').expect(201);

      const list = await members(a.token).expect(200);
      expect(list.body.data.map((m: { email: string }) => m.email)).toEqual([a.email]);
      expect((await http().get('/v1/merchant/team/invites').set(auth(a.token))).body.data).toHaveLength(0);
    });

    it('cannot change, remove or revoke things that belong to another merchant', async () => {
      const a = await signup(app);
      const b = await signup(app);
      const bMember = await addMember(b, 'SUPPORT');
      const bInvite = await invite(b.token, 'b-invite@team.test', 'support').expect(201);

      await setRole(a.token, bMember.userId, 'owner').expect(404);
      await remove(a.token, bMember.userId).expect(404);
      await remove(a.token, b.userId).expect(404);
      await http().delete(`/v1/merchant/team/invites/${bInvite.body.id}`).set(auth(a.token)).expect(404);

      expect(await prisma.membership.count({ where: { merchantId: b.merchantId } })).toBe(2); // owner + bMember
      expect(await prisma.merchantInvite.count({ where: { revokedAt: null } })).toBe(1);
    });

    it('acts on the active merchant only for a user who owns two', async () => {
      const a = await signup(app);
      const b = await signup(app);
      const shared = await addMember(a, 'OWNER'); // owns a's merchant (active) and their own
      const victim = await addMember(b, 'SUPPORT');
      await prisma.membership.create({ data: { merchantId: b.merchantId, userId: shared.userId, role: 'OWNER' } });

      await remove(shared.token, victim.userId).expect(404); // active merchant is a's
      await http()
        .post('/v1/auth/switch-merchant')
        .set(auth(shared.token))
        .send({ merchant_id: b.merchantId })
        .expect(200);
      await remove(shared.token, victim.userId).expect(204);
    });

    it('does not send an invite email when the request is refused', async () => {
      const owner = await signup(app);
      const dev = await addMember(owner, 'DEVELOPER');
      await invite(dev.token, 'blocked@team.test', 'support').expect(403);
      expect(await countEmails('blocked@team.test')).toBe(0);
      expect(await prisma.merchantInvite.count()).toBe(0);
    });
  });
});
