import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { API_URL, DATABASE_URL, MOCK_PHONEPE_URL } from './env';

type Key = { key: string; secret: string };

export interface Merchant {
  /** For logging in through the browser. */
  email: string;
  password: string;
  token: string;
  live: Key;
  sandbox: Key;
}

async function call<T>(path: string, init: { token?: string; key?: Key; body?: unknown; method?: string } = {}) {
  const res = await fetch(`${API_URL}/v1${path}`, {
    method: init.method ?? (init.body ? 'POST' : 'GET'),
    headers: {
      'Content-Type': 'application/json',
      ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}),
      ...(init.key ? { 'X-Api-Key': init.key.key, 'X-Api-Secret': init.key.secret } : {}),
    },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  const json: unknown = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${path} -> ${res.status} ${JSON.stringify(json)}`);
  return json as T;
}

/** Approved merchant with live + sandbox keys and one manual UPI account. */
export async function createMerchant(): Promise<Merchant> {
  const email = `e2e-${randomUUID()}@shop.test`;
  const password = 'e2e-password-123';
  const { access_token: token } = await call<{ access_token: string }>('/auth/signup', {
    body: { name: 'E2E Owner', business_name: 'Chai Point E2E', email, password },
  });
  const me = await call<{ merchant: { id: string } }>('/auth/me', { token });

  const db = new Client({ connectionString: DATABASE_URL });
  await db.connect();
  await db.query(`UPDATE "Merchant" SET status = 'ACTIVE' WHERE id = $1`, [me.merchant.id]);
  // Live keys need a verified owner email.
  await db.query(
    `UPDATE "User" SET "emailVerified" = now() WHERE id = (SELECT "userId" FROM "Membership" WHERE "merchantId" = $1 AND role = 'OWNER' LIMIT 1)`,
    [me.merchant.id],
  );
  await db.end();

  await call('/merchant/settings', { token, method: 'PATCH', body: { allowed_redirect_domains: ['shop.test'] } });
  const live = await call<Key>('/merchant/api-keys', { token, body: { environment: 'live' } });
  const sandbox = await call<Key>('/merchant/api-keys', { token, body: { environment: 'sandbox' } });
  await call('/merchant/payment-accounts', {
    token,
    body: { provider: 'manual_upi', label: 'Main', upi_id: 'chaipoint@okaxis', payee_name: 'Chai Point' },
  });
  return { email, password, token, live, sandbox };
}

/** Approved merchant whose only payment account is PhonePe PG (in test mode). */
export async function createPhonePeMerchant(): Promise<{ token: string; live: Key }> {
  const { access_token: token } = await call<{ access_token: string }>('/auth/signup', {
    body: {
      name: 'E2E PG Owner',
      business_name: 'Gateway Shop E2E',
      email: `e2e-pg-${randomUUID()}@shop.test`,
      password: 'e2e-password-123',
    },
  });
  const me = await call<{ merchant: { id: string } }>('/auth/me', { token });

  const db = new Client({ connectionString: DATABASE_URL });
  await db.connect();
  await db.query(`UPDATE "Merchant" SET status = 'ACTIVE' WHERE id = $1`, [me.merchant.id]);
  // Live keys need a verified owner email.
  await db.query(
    `UPDATE "User" SET "emailVerified" = now() WHERE id = (SELECT "userId" FROM "Membership" WHERE "merchantId" = $1 AND role = 'OWNER' LIMIT 1)`,
    [me.merchant.id],
  );
  await db.end();

  const live = await call<Key>('/merchant/api-keys', { token, body: { environment: 'live' } });
  await call('/merchant/payment-accounts', {
    token,
    body: {
      provider: 'phonepe_pg',
      label: 'PhonePe',
      test_mode: true,
      credentials: {
        client_id: 'e2e-client-id',
        client_secret: 'e2e-client-secret',
        client_version: '1',
        webhook_username: 'e2e-webhook-user',
        webhook_password: 'e2e-webhook-pass',
      },
    },
  });
  return { token, live };
}

/** Tells the mock PhonePe server that the customer paid this order. */
export async function completeAtPhonePe(orderNo: string) {
  const res = await fetch(`${MOCK_PHONEPE_URL}/_test/complete/${orderNo}`, { method: 'POST' });
  if (!res.ok) throw new Error(`mock PhonePe: ${res.status}`);
}

export async function createOrder(key: Key, body: Record<string, unknown> = {}) {
  const order = await call<{ order_no: string }>('/orders', {
    key,
    body: { amount: '249.50', client_order_id: `e2e-${randomUUID()}`, ...body },
  });
  return order.order_no;
}

export function approveUtr(token: string, orderNo: string, utr: string, amount: string) {
  return call(`/merchant/orders/${orderNo}/approve-utr`, { token, body: { utr, amount_received: amount } });
}

/** A merchant that has signed up and verified its email but is still waiting for an admin (status pending). */
export async function createPendingMerchant(): Promise<{ name: string; email: string }> {
  const name = `Pending Shop ${randomUUID().slice(0, 8)}`;
  const email = `e2e-pending-${randomUUID()}@shop.test`;
  await call('/auth/signup', {
    body: { name: 'Pending Owner', business_name: name, email, password: 'e2e-password-123' },
  });
  const db = new Client({ connectionString: DATABASE_URL });
  await db.connect();
  await db.query(`UPDATE "User" SET "emailVerified" = now() WHERE email = $1`, [email]);
  await db.end();
  return { name, email };
}

/**
 * A platform admin with two-factor authentication already on. `secret` lets the test make codes.
 * (Admins are made by hand in the database; 2FA is set up through the API like any user would.)
 */
export async function createAdmin(
  makeCode: (secret: string) => string,
): Promise<{ email: string; password: string; secret: string }> {
  const email = `e2e-admin-${randomUUID()}@shop.test`;
  const password = 'e2e-password-123';
  const { access_token: token } = await call<{ access_token: string }>('/auth/signup', {
    body: { name: 'E2E Admin', business_name: 'Admin Co', email, password },
  });
  const db = new Client({ connectionString: DATABASE_URL });
  await db.connect();
  await db.query(`UPDATE "User" SET "isAdmin" = true WHERE email = $1`, [email]);
  await db.end();

  const { secret } = await call<{ secret: string }>('/auth/2fa/setup', { token, method: 'POST', body: {} });
  await call('/auth/2fa/confirm', { token, body: { code: makeCode(secret) } });
  return { email, password, secret };
}
