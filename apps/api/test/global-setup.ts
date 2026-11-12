import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { RedisContainer } from '@testcontainers/redis';
import { execSync } from 'node:child_process';
import { GenericContainer, Wait } from 'testcontainers';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

/** Starts a throwaway Postgres for the test run and applies all migrations. */
export default async function globalSetup() {
  const container = await new PostgreSqlContainer('postgres:16-alpine').start();
  (globalThis as Record<string, unknown>).__PG_CONTAINER__ = container;

  // Redis for the webhook queue tests.
  const redis = await new RedisContainer('redis:7-alpine').start();
  (globalThis as Record<string, unknown>).__REDIS_CONTAINER__ = redis;
  process.env.REDIS_URL = redis.getConnectionUrl();

  // Mailpit catches the emails the app sends; tests read them back through its HTTP API.
  const mailpit = await new GenericContainer('axllent/mailpit:v1.21')
    .withExposedPorts(1025, 8025)
    .withWaitStrategy(Wait.forHttp('/readyz', 8025))
    .start();
  (globalThis as Record<string, unknown>).__MAILPIT_CONTAINER__ = mailpit;
  process.env.SMTP_HOST = mailpit.getHost();
  process.env.SMTP_PORT = String(mailpit.getMappedPort(1025));
  process.env.MAILPIT_URL = `http://${mailpit.getHost()}:${mailpit.getMappedPort(8025)}`;

  process.env.DATABASE_URL = container.getConnectionUri();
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
