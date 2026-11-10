import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { execSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

/** Starts a throwaway Postgres for the test run and applies all migrations. */
export default async function globalSetup() {
  const container = await new PostgreSqlContainer('postgres:16-alpine').start();
  (globalThis as Record<string, unknown>).__PG_CONTAINER__ = container;

  process.env.DATABASE_URL = container.getConnectionUri();
  process.env.JWT_SECRET = 'test-secret-that-is-long-enough-for-hs256-signing';
  process.env.PUBLIC_WEB_URL = 'https://pay.test';
  process.env.ORDER_EXPIRY_MINUTES = '15';
  process.env.THROTTLE_DISABLED = 'true';
  // Test-only key, generated fresh for each run.
  process.env.CREDENTIALS_ENCRYPTION_KEY = randomBytes(32).toString('base64');

  execSync('npx prisma migrate deploy', {
    cwd: join(__dirname, '..'),
    env: process.env,
    stdio: 'pipe',
  });
}
