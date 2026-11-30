import { ForbiddenException, NotFoundException } from '@nestjs/common';
import type { MerchantStatus, Prisma } from '@prisma/client';

/** Lock before the order. A suspension must finish before this check or wait until the money action commits. */
export async function assertMerchantNotSuspended(tx: Prisma.TransactionClient, merchantId: string): Promise<void> {
  const [merchant] = await tx.$queryRaw<{ status: MerchantStatus }[]>`
    SELECT status::text AS status FROM "Merchant" WHERE id = ${merchantId} FOR SHARE`;
  if (!merchant) throw new NotFoundException('Merchant not found.');
  if (merchant.status === 'SUSPENDED') throw new ForbiddenException('Merchant account is suspended.');
}
