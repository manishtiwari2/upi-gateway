import type { Prisma, User } from '@prisma/client';
import * as argon2 from 'argon2';

export const MAX_PASSWORD_TRIES = 10;
export const PASSWORD_WINDOW_MINUTES = 15;

export const CLEAR_PASSWORD_CHECK_FAILURES = { passwordCheckFailCount: 0, passwordCheckWindowStart: null };

export async function lockUser(tx: Prisma.TransactionClient, userId: string): Promise<User> {
  await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
  return tx.user.findUniqueOrThrow({ where: { id: userId } });
}

/** The caller holds the user lock and commits the transaction when the password check returns false. */
export async function checkCurrentPassword(
  tx: Prisma.TransactionClient,
  user: User,
  password: string,
): Promise<boolean> {
  const now = new Date();
  const windowStart = user.passwordCheckWindowStart;
  const windowOpen = windowStart !== null && now.getTime() - windowStart.getTime() < PASSWORD_WINDOW_MINUTES * 60_000;
  const failures = windowOpen ? user.passwordCheckFailCount : 0;
  if (failures >= MAX_PASSWORD_TRIES) return false;

  const valid = await argon2.verify(user.passwordHash, password);
  if (!valid || windowStart !== null) {
    await tx.user.update({
      where: { id: user.id },
      data: valid
        ? CLEAR_PASSWORD_CHECK_FAILURES
        : { passwordCheckFailCount: failures + 1, passwordCheckWindowStart: windowOpen ? windowStart : now },
    });
  }
  return valid;
}
