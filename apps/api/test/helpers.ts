import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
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
      "Membership", "User", "Merchant" CASCADE
  `);
}

let counter = 0;

/** Signs up a new merchant owner and returns their token and ids. */
export async function signup(app: INestApplication) {
  counter += 1;
  const email = `owner${counter}-${Date.now()}@shop.test`;
  const res = await request(app.getHttpServer())
    .post('/v1/auth/signup')
    .send({ name: 'Owner', business_name: `Shop ${counter}`, email, password: 'correct-horse-battery' })
    .expect(201);
  const token: string = res.body.access_token;
  const me = await request(app.getHttpServer()).get('/v1/auth/me').set('Authorization', `Bearer ${token}`).expect(200);
  return { token, email, merchantId: me.body.merchant.id as string, userId: me.body.user.id as string };
}

export async function approve(prisma: PrismaService, merchantId: string) {
  await prisma.merchant.update({ where: { id: merchantId }, data: { status: 'ACTIVE' } });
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
