import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';

export async function createApp(): Promise<{ app: INestApplication; prisma: PrismaService }> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication();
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

export async function createAccount(
  app: INestApplication,
  token: string,
  overrides: Record<string, unknown> = {},
) {
  const res = await request(app.getHttpServer())
    .post('/v1/merchant/payment-accounts')
    .set('Authorization', `Bearer ${token}`)
    .send({ provider: 'manual_upi', label: 'Main', upi_id: 'shop@okaxis', payee_name: 'Shop', ...overrides })
    .expect(201);
  return res.body as { id: string; is_default: boolean };
}

export function asKey(req: request.Test, key: { key: string; secret: string }) {
  return req.set('X-Api-Key', key.key).set('X-Api-Secret', key.secret);
}
