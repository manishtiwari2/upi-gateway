import { ForbiddenException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

/** Money actions (UTR approval, refunds) stop while an admin has the merchant suspended, from any entry point. */
export async function assertMerchantNotSuspended(tx: Prisma.TransactionClient, merchantId: string): Promise<void> {
  const merchant = await tx.merchant.findUniqueOrThrow({ where: { id: merchantId }, select: { status: true } });
  if (merchant.status === 'SUSPENDED') throw new ForbiddenException('Merchant account is suspended.');
}
