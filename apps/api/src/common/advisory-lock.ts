import type { PrismaService } from '../prisma/prisma.service';

export interface AdvisoryLockOptions {
  /** How long the lock may be held. After this the holding transaction is ended and the lock is released. */
  maxDurationMs?: number;
}

/**
 * Runs `fn` only if no other process holds the Postgres advisory lock `name` right now; otherwise skips it and
 * returns false. With two or more workers, each scheduled job then runs once per tick instead of once per worker.
 *
 * The lock is a transaction-level lock (`pg_try_advisory_xact_lock`) held by a dedicated transaction for as long
 * as `fn` runs; `fn` itself uses normal connections. If the process dies, Postgres ends the transaction and frees
 * the lock, so a crash never leaves a job locked forever.
 */
export async function withAdvisoryLock(
  prisma: PrismaService,
  name: string,
  fn: () => Promise<unknown>,
  options: AdvisoryLockOptions = {},
): Promise<boolean> {
  const maxDurationMs = options.maxDurationMs ?? 10 * 60_000;
  return prisma.$transaction(
    async (tx) => {
      const rows = await tx.$queryRaw<{ locked: boolean }[]>`
        SELECT pg_try_advisory_xact_lock(hashtext(${`job:${name}`})) AS locked`;
      if (!rows[0]?.locked) return false;
      await fn();
      return true;
    },
    { maxWait: 5_000, timeout: maxDurationMs },
  );
}
