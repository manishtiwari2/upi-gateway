import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaClient } from '@prisma/client';

/** The same URL with exactly one pooled connection, so lock and unlock always run on the same session. */
function singleConnectionUrl(databaseUrl: string): string {
  const url = new URL(databaseUrl);
  url.searchParams.set('connection_limit', '1');
  return url.toString();
}

/**
 * Cross-worker job locks: Postgres session-level advisory locks on a dedicated connection, outside the main
 * Prisma pool. A running job therefore never holds a pool connection its own queries need, and there is no
 * transaction timeout that could free the lock while the job is still running. If the connection or the process
 * dies, Postgres frees the lock. Within one process a job never overlaps itself (session locks are re-entrant, so
 * that check is done here).
 */
@Injectable()
export class JobLock implements OnModuleDestroy {
  private readonly logger = new Logger(JobLock.name);
  private readonly client: PrismaClient;
  private readonly running = new Set<string>();

  constructor(config: ConfigService) {
    this.client = new PrismaClient({ datasourceUrl: singleConnectionUrl(config.getOrThrow<string>('DATABASE_URL')) });
  }

  /** Runs `fn` if no worker holds the lock `name`; returns false when skipped. Errors from `fn` are thrown. */
  async run(name: string, fn: () => Promise<unknown>): Promise<boolean> {
    if (this.running.has(name)) return false;
    this.running.add(name);
    const key = `job:${name}`;
    try {
      const rows = await this.client.$queryRaw<{ locked: boolean }[]>`
        SELECT pg_try_advisory_lock(hashtext(${key})) AS locked`;
      if (!rows[0]?.locked) return false;
      try {
        await fn();
        return true;
      } finally {
        await this.client.$queryRaw`SELECT pg_advisory_unlock(hashtext(${key}))`.catch((error: Error) =>
          // The lock goes away with the session anyway; a failed unlock only delays the next run.
          this.logger.warn(`Could not release job lock ${name}: ${error.message}`),
        );
      }
    } finally {
      this.running.delete(name);
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.client.$disconnect();
  }
}
