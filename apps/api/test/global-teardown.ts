import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { StartedRedisContainer } from '@testcontainers/redis';
import type { StartedTestContainer } from 'testcontainers';

export default async function globalTeardown() {
  const state = globalThis as Record<string, unknown>;
  await (state.__PG_CONTAINER__ as StartedPostgreSqlContainer | undefined)?.stop();
  await (state.__REDIS_CONTAINER__ as StartedRedisContainer | undefined)?.stop();
  await (state.__MAILPIT_CONTAINER__ as StartedTestContainer | undefined)?.stop();
}
