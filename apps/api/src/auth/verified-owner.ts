import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';

/**
 * A merchant may get live API keys, and be approved, only once at least one of its owners
 * has confirmed their email address.
 */
export async function hasVerifiedOwner(
  db: PrismaService | Prisma.TransactionClient,
  merchantId: string,
): Promise<boolean> {
  const owner = await db.membership.findFirst({
    where: { merchantId, role: 'OWNER', user: { emailVerified: { not: null } } },
    select: { id: true },
  });
  return owner !== null;
}
