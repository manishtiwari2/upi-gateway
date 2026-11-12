import { execSync } from 'node:child_process';
import { join } from 'node:path';
import { Client } from 'pg';
import { DATABASE_URL, E2E_DB_NAME, MAILPIT_URL, PG_SERVER_URL } from './env';

/** Creates the e2e database if needed, applies migrations and empties it. */
export default async function globalSetup() {
  // The dashboard tests read verification and invite emails from Mailpit.
  const mailpit = await fetch(`${MAILPIT_URL}/api/v1/info`).catch(() => null);
  if (!mailpit?.ok) {
    throw new Error(`Mailpit is not reachable at ${MAILPIT_URL}. Start it with: docker compose up -d`);
  }

  const admin = new Client({ connectionString: `${PG_SERVER_URL}/postgres` });
  await admin.connect();
  const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [E2E_DB_NAME]);
  if (exists.rowCount === 0) await admin.query(`CREATE DATABASE "${E2E_DB_NAME}"`);
  await admin.end();

  execSync('npx prisma migrate deploy', {
    cwd: join(__dirname, '../apps/api'),
    env: { ...process.env, DATABASE_URL },
    stdio: 'pipe',
  });

  const db = new Client({ connectionString: DATABASE_URL });
  await db.connect();
  await db.query(`
    TRUNCATE "WebhookDelivery", "WebhookOutbox", "Refund", "IdempotencyKey", "Order",
      "PaymentAccount", "WebhookEndpoint", "ApiKey", "AuditLog", "Subscription",
      "Membership", "User", "Merchant" CASCADE
  `);
  await db.end();
}
