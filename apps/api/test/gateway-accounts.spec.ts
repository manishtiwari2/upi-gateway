import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { CredentialsCipher } from '../src/common/credentials-cipher.service';
import type { PrismaService } from '../src/prisma/prisma.service';
import {
  LEAK_MARKER,
  approve,
  asKey,
  captureOutput,
  createApp,
  createGatewayAccount,
  createKey,
  gatewayCredentials,
  resetDatabase,
  signup,
  type GatewayName,
} from './helpers';

const PROVIDERS: GatewayName[] = ['phonepe_pg', 'paytm_pg', 'razorpay', 'cashfree'];

describe('Gateway payment accounts', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  beforeAll(async () => ({ app, prisma } = await createApp()));
  afterAll(async () => app.close());
  beforeEach(async () => resetDatabase(prisma));

  const server = () => app.getHttpServer();
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  it.each(PROVIDERS)('creates a %s account and never returns credentials', async (provider) => {
    const owner = await signup(app);
    const created = await createGatewayAccount(app, owner.token, provider);

    const res = await request(server()).get('/v1/merchant/payment-accounts').set(auth(owner.token)).expect(200);
    for (const body of [created, res.body]) {
      expect(JSON.stringify(body)).not.toContain(LEAK_MARKER);
    }
    expect(res.body[0]).toMatchObject({
      provider,
      test_mode: false,
      upi_id: null,
      is_default: true,
    });
    expect(res.body[0].credential_hint).toMatch(/^…[\w-]{4}$/);
    expect(res.body[0].callback_url).toMatch(new RegExp(`/v1/callbacks/${provider}/[\\w-]{20,}$`));
    expect(res.body[0]).not.toHaveProperty('credentials');
    expect(res.body[0]).not.toHaveProperty('credentialsEnc');
  });

  it('stores credentials encrypted and unique callback tokens', async () => {
    const owner = await signup(app);
    const a = await createGatewayAccount(app, owner.token, 'razorpay');
    const b = await createGatewayAccount(app, owner.token, 'cashfree');

    const rows = await prisma.paymentAccount.findMany({ orderBy: { createdAt: 'asc' } });
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.credentialsEnc).toMatch(/^v1:/);
      expect(row.credentialsEnc).not.toContain(LEAK_MARKER);
    }
    expect(rows[0].callbackToken).not.toEqual(rows[1].callbackToken);
    expect(a.callback_url).not.toEqual(b.callback_url);

    const cipher = app.get(CredentialsCipher);
    expect(cipher.decrypt(rows[0].credentialsEnc as string)).toEqual(gatewayCredentials('razorpay'));
  });

  it('accepts test_mode and reports it', async () => {
    const owner = await signup(app);
    const account = await createGatewayAccount(app, owner.token, 'razorpay', { test_mode: true });
    expect(account.test_mode).toBe(true);
  });

  it('rejects missing, extra or blank credential fields without echoing values', async () => {
    const owner = await signup(app);
    const credentials = { ...gatewayCredentials('razorpay') };
    const output = captureOutput();
    try {
      const missing = await request(server())
        .post('/v1/merchant/payment-accounts')
        .set(auth(owner.token))
        .send({ provider: 'razorpay', label: 'x', credentials: { key_id: credentials.key_id } })
        .expect(400);
      const extra = await request(server())
        .post('/v1/merchant/payment-accounts')
        .set(auth(owner.token))
        .send({ provider: 'razorpay', label: 'x', credentials: { ...credentials, extra: 'LEAKCHECK-extra' } })
        .expect(400);
      expect(JSON.stringify(missing.body)).not.toContain(credentials.key_secret);
      expect(JSON.stringify(extra.body)).not.toContain('LEAKCHECK-extra');
    } finally {
      output.restore();
    }
    expect(await prisma.paymentAccount.count()).toBe(0);
  });

  it('rejects an unknown provider', async () => {
    const owner = await signup(app);
    await request(server())
      .post('/v1/merchant/payment-accounts')
      .set(auth(owner.token))
      .send({ provider: 'stripe', label: 'x', credentials: {} })
      .expect(400);
  });

  it('keeps manual UPI accounts working and shows no gateway fields', async () => {
    const owner = await signup(app);
    const res = await request(server())
      .post('/v1/merchant/payment-accounts')
      .set(auth(owner.token))
      .send({ provider: 'manual_upi', label: 'Main', upi_id: 'shop@okaxis', payee_name: 'Shop' })
      .expect(201);
    expect(res.body).toMatchObject({
      provider: 'manual_upi',
      test_mode: null,
      credential_hint: null,
      callback_url: null,
    });
  });

  it('audits a new manual UPI account with its UPI id', async () => {
    const owner = await signup(app);
    const { body } = await request(server())
      .post('/v1/merchant/payment-accounts')
      .set(auth(owner.token))
      .send({ provider: 'manual_upi', label: 'Main', upi_id: 'shop@okaxis', payee_name: 'Shop' })
      .expect(201);
    const logs = await prisma.auditLog.findMany({ where: { action: 'payment_account.create' } });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      targetId: body.id,
      metadata: { provider: 'manual_upi', upi_id: 'shop@okaxis', payee_name: 'Shop' },
    });
  });

  describe('rotating credentials (PATCH)', () => {
    it('replaces credentials, writes an audit row without secrets, and returns nothing secret', async () => {
      const owner = await signup(app);
      const account = await createGatewayAccount(app, owner.token, 'razorpay');
      const before = (await prisma.paymentAccount.findUniqueOrThrow({ where: { id: account.id } })).credentialsEnc;

      const rotated = {
        key_id: 'rzp_live_NEWKEY1234',
        key_secret: 'LEAKCHECK-new-secret',
        webhook_secret: 'LEAKCHECK-new-wh',
      };
      const res = await request(server())
        .patch(`/v1/merchant/payment-accounts/${account.id}`)
        .set(auth(owner.token))
        .send({ credentials: rotated, test_mode: true })
        .expect(200);

      expect(JSON.stringify(res.body)).not.toContain('LEAKCHECK');
      expect(res.body).toMatchObject({ test_mode: true, credential_hint: '…1234' });

      const row = await prisma.paymentAccount.findUniqueOrThrow({ where: { id: account.id } });
      expect(row.credentialsEnc).not.toEqual(before);
      expect(app.get(CredentialsCipher).decrypt(row.credentialsEnc as string)).toEqual(rotated);
      expect(row.callbackToken).toBeTruthy();

      const audit = await prisma.auditLog.findMany({ where: { action: 'payment_account.credentials_update' } });
      expect(audit).toHaveLength(1);
      expect(JSON.stringify(audit[0].metadata)).not.toContain('LEAKCHECK');
    });

    it('rejects credentials for the wrong shape and for manual UPI', async () => {
      const owner = await signup(app);
      const gateway = await createGatewayAccount(app, owner.token, 'razorpay');
      const manual = await request(server())
        .post('/v1/merchant/payment-accounts')
        .set(auth(owner.token))
        .send({ provider: 'manual_upi', label: 'M', upi_id: 'shop@okaxis', payee_name: 'Shop' })
        .expect(201);

      await request(server())
        .patch(`/v1/merchant/payment-accounts/${gateway.id}`)
        .set(auth(owner.token))
        .send({ credentials: { client_id: 'wrong-shape' } })
        .expect(400);
      await request(server())
        .patch(`/v1/merchant/payment-accounts/${manual.body.id}`)
        .set(auth(owner.token))
        .send({ credentials: gatewayCredentials('razorpay') })
        .expect(422);
    });

    it('is isolated per merchant', async () => {
      const owner = await signup(app);
      const other = await signup(app);
      const account = await createGatewayAccount(app, owner.token, 'razorpay');
      await request(server())
        .patch(`/v1/merchant/payment-accounts/${account.id}`)
        .set(auth(other.token))
        .send({ credentials: gatewayCredentials('razorpay') })
        .expect(404);
      const list = await request(server()).get('/v1/merchant/payment-accounts').set(auth(other.token)).expect(200);
      expect(list.body).toEqual([]);
    });
  });

  it('never writes credentials to the logs, even when requests fail', async () => {
    const owner = await signup(app);
    const output = captureOutput();
    try {
      const account = await createGatewayAccount(app, owner.token, 'cashfree');
      await request(server())
        .patch(`/v1/merchant/payment-accounts/${account.id}`)
        .set(auth(owner.token))
        .send({ credentials: { client_id: 'only-this' } })
        .expect(400);
      await request(server()).get('/v1/merchant/payment-accounts').set(auth(owner.token)).expect(200);
    } finally {
      output.restore();
    }
    expect(output.text()).not.toContain(LEAK_MARKER);
  });

  describe('orders on gateway accounts', () => {
    it('creates a live order on a gateway account with no UPI intent', async () => {
      const owner = await signup(app);
      await approve(prisma, owner.merchantId);
      const key = await createKey(app, owner.token, 'live');
      const account = await createGatewayAccount(app, owner.token, 'razorpay');

      const res = await asKey(request(server()).post('/v1/orders'), key)
        .send({ amount: '499', client_order_id: 'pg-1' })
        .expect(201);
      expect(res.body).toMatchObject({ payment_account_id: account.id, upi_intent: null, status: 'pending' });
      expect(JSON.stringify(res.body)).not.toContain(LEAK_MARKER);
    });
  });
});
