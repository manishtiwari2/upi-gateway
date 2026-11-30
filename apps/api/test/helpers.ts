import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { setTimeout as delay } from 'node:timers/promises';
import { generate } from 'otplib';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';

export async function createApp(): Promise<{ app: INestApplication; prisma: PrismaService }> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication({ rawBody: true });
  app.setGlobalPrefix('v1');
  await app.init();
  return { app, prisma: app.get(PrismaService) };
}

export async function resetDatabase(prisma: PrismaService) {
  await prisma.$executeRawUnsafe(`
    TRUNCATE "WebhookDelivery", "WebhookOutbox", "Refund", "IdempotencyKey", "Order",
      "PaymentAccount", "WebhookEndpoint", "ApiKey", "AuditLog", "Subscription",
      "Session", "Membership", "User", "Merchant" CASCADE
  `);
}

let counter = 0;

/**
 * Signs up a new merchant owner and returns their token and ids.
 *
 * New merchants start on the free plan, whose small limits (2 payment accounts, 2 webhook endpoints, 2 team
 * members) would get in the way of specs about other things. So by default the merchant is moved to the pro plan
 * here; specs about the limits themselves ask for `{ plan: 'free' }`.
 */
export async function signup(app: INestApplication, options: { plan?: 'free' | 'starter' | 'pro' } = {}) {
  counter += 1;
  const email = `owner${counter}-${Date.now()}@shop.test`;
  const res = await request(app.getHttpServer())
    .post('/v1/auth/signup')
    .send({ name: 'Owner', business_name: `Shop ${counter}`, email, password: 'correct-horse-battery' })
    .expect(201);
  const token: string = res.body.access_token;
  const me = await request(app.getHttpServer()).get('/v1/auth/me').set('Authorization', `Bearer ${token}`).expect(200);
  const merchantId = me.body.merchant.id as string;
  const plan = options.plan ?? 'pro';
  if (plan !== 'free') {
    await app.get(PrismaService).subscription.update({ where: { merchantId }, data: { plan } });
  }
  return { token, email, merchantId, userId: me.body.user.id as string };
}

/** Approves the merchant the way an admin would, and confirms its owners' emails (approval and live keys need that). */
export async function approve(prisma: PrismaService, merchantId: string) {
  await prisma.merchant.update({ where: { id: merchantId }, data: { status: 'ACTIVE' } });
  await prisma.user.updateMany({
    where: { emailVerified: null, memberships: { some: { merchantId, role: 'OWNER' } } },
    data: { emailVerified: new Date() },
  });
}

/** Starts the HTTP request during a suspension and commits when Postgres confirms it is waiting on the lock. */
export async function duringMerchantSuspension(prisma: PrismaService, merchantId: string, start: () => request.Test) {
  const { response } = await prisma.$transaction(async (tx) => {
    const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`
      SELECT pg_backend_pid() AS pid FROM "Merchant" WHERE id = ${merchantId} FOR UPDATE`;
    await tx.merchant.update({ where: { id: merchantId, status: 'ACTIVE' }, data: { status: 'SUSPENDED' } });
    const response = Promise.resolve(start());

    const deadline = Date.now() + 2_000;
    while (Date.now() < deadline) {
      const [{ waiting }] = await prisma.$queryRaw<{ waiting: boolean }[]>`
        SELECT EXISTS (SELECT 1 FROM pg_stat_activity
          WHERE datname = current_database() AND ${pid} = ANY(pg_blocking_pids(pid))) AS waiting`;
      if (waiting) return { response };
      await delay(20);
    }
    throw new Error('The request did not wait for the merchant suspension.');
  });
  return response;
}

/**
 * A platform admin who can use admin routes: isAdmin, 2FA turned on, and a session that is verified with it.
 * (Turning 2FA on in a session marks that session verified.)
 */
export async function makeAdmin(app: INestApplication, prisma: PrismaService) {
  const admin = await signup(app);
  await prisma.user.update({ where: { id: admin.userId }, data: { isAdmin: true } });
  const auth = { Authorization: `Bearer ${admin.token}` };
  const setup = await request(app.getHttpServer()).post('/v1/auth/2fa/setup').set(auth).expect(200);
  await request(app.getHttpServer())
    .post('/v1/auth/2fa/confirm')
    .set(auth)
    .send({ code: await generate({ secret: setup.body.secret as string }) })
    .expect(200);
  return admin;
}

export interface CapturedEmail {
  subject: string;
  text: string;
  html: string;
  /** First link in the text body. */
  link: string;
  /** The `token` query parameter of that link. */
  token: string;
}

/** Links carry the token as `?token=...` (verify, reset) or as the last path segment (`/invite/<token>`). */
function tokenFromLink(link: string): string {
  const url = new URL(link);
  return url.searchParams.get('token') ?? decodeURIComponent(url.pathname.split('/').pop() ?? '');
}

/** Reads the newest email sent to an address from Mailpit's HTTP API. Waits a few seconds for it to arrive. */
export async function getEmail(to: string, subjectContains?: string): Promise<CapturedEmail> {
  const base = process.env.MAILPIT_URL as string;
  for (let attempt = 0; attempt < 40; attempt++) {
    const search = await fetch(`${base}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`);
    const { messages } = (await search.json()) as { messages: { ID: string; Subject: string }[] };
    const match = messages.find((m) => !subjectContains || m.Subject.includes(subjectContains));
    if (match) {
      const full = (await (await fetch(`${base}/api/v1/message/${match.ID}`)).json()) as {
        Subject: string;
        Text: string;
        HTML: string;
      };
      const link = /https?:\/\/\S+/.exec(full.Text)?.[0] ?? '';
      return {
        subject: full.Subject,
        text: full.Text,
        html: full.HTML,
        link,
        token: link ? tokenFromLink(link) : '',
      };
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`No email to ${to}${subjectContains ? ` about "${subjectContains}"` : ''} arrived in Mailpit.`);
}

/** How many emails Mailpit holds for an address. */
export async function countEmails(to: string): Promise<number> {
  const res = await fetch(`${process.env.MAILPIT_URL}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`);
  return ((await res.json()) as { messages: unknown[] }).messages.length;
}

export async function createKey(app: INestApplication, token: string, environment: 'live' | 'sandbox') {
  const res = await request(app.getHttpServer())
    .post('/v1/merchant/api-keys')
    .set('Authorization', `Bearer ${token}`)
    .send({ environment })
    .expect(201);
  return { id: res.body.id as string, key: res.body.key as string, secret: res.body.secret as string };
}

export async function createAccount(app: INestApplication, token: string, overrides: Record<string, unknown> = {}) {
  const res = await request(app.getHttpServer())
    .post('/v1/merchant/payment-accounts')
    .set('Authorization', `Bearer ${token}`)
    .send({ provider: 'manual_upi', label: 'Main', upi_id: 'shop@okaxis', payee_name: 'Shop', ...overrides })
    .expect(201);
  return res.body as { id: string; is_default: boolean };
}

export type GatewayName = 'phonepe_pg' | 'paytm_pg' | 'razorpay' | 'cashfree';

/** Fake credentials with an easy-to-spot marker, so tests can prove they never leak. */
export const LEAK_MARKER = 'LEAKCHECK';

/** An error body without its request_id, which is new on every response, so two answers can be compared. */
export function withoutRequestId(body: Record<string, unknown>): Record<string, unknown> {
  const { request_id: _requestId, ...rest } = body;
  return rest;
}

export function gatewayCredentials(provider: GatewayName): Record<string, string> {
  const v = (name: string) => `${LEAK_MARKER}-${provider}-${name}`;
  switch (provider) {
    case 'phonepe_pg':
      return {
        client_id: v('client_id'),
        client_secret: v('client_secret'),
        client_version: '1',
        webhook_username: v('wh_user'),
        webhook_password: v('wh_pass'),
      };
    case 'paytm_pg':
      return { merchant_id: v('merchant_id'), merchant_key: `${LEAK_MARKER}-mk0001`, website: 'WEBSTAGING' }; // key is exactly 16 characters
    case 'razorpay':
      return { key_id: v('key_id'), key_secret: v('key_secret'), webhook_secret: v('webhook_secret') };
    case 'cashfree':
      return { client_id: v('client_id'), client_secret: v('client_secret') };
  }
}

export async function createGatewayAccount(
  app: INestApplication,
  token: string,
  provider: GatewayName = 'razorpay',
  overrides: Record<string, unknown> = {},
) {
  const res = await request(app.getHttpServer())
    .post('/v1/merchant/payment-accounts')
    .set('Authorization', `Bearer ${token}`)
    .send({ provider, label: `${provider} account`, credentials: gatewayCredentials(provider), ...overrides })
    .expect(201);
  return res.body as { id: string; callback_url: string; credential_hint: string | null; test_mode: boolean };
}

/** Collects everything written to stdout/stderr (Nest logs and console) while a test runs. */
export function captureOutput() {
  const chunks: string[] = [];
  const out = jest.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
    chunks.push(String(chunk));
    return true;
  });
  const err = jest.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
    chunks.push(String(chunk));
    return true;
  });
  return {
    text: () => chunks.join(''),
    restore: () => {
      out.mockRestore();
      err.mockRestore();
    },
  };
}

export function asKey(req: request.Test, key: { key: string; secret: string }) {
  return req.set('X-Api-Key', key.key).set('X-Api-Secret', key.secret);
}
