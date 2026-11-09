import { Injectable, NotFoundException } from '@nestjs/common';
import type { PaymentAccount, Prisma } from '@prisma/client';
import {
  paiseToRupees,
  rupeesToPaise,
  type CreatePaymentAccountInput,
  type UpdatePaymentAccountInput,
} from '@upi/shared';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class PaymentAccountsService {
  constructor(private readonly prisma: PrismaService) {}

  async create(merchantId: string, input: CreatePaymentAccountInput) {
    const account = await this.prisma.$transaction(async (tx) => {
      // The first account becomes the default automatically.
      const existing = await tx.paymentAccount.count({ where: { merchantId, environment: 'LIVE' } });
      const makeDefault = input.is_default === true || existing === 0;
      if (makeDefault) await this.clearDefault(tx, merchantId);

      return tx.paymentAccount.create({
        data: {
          merchantId,
          environment: 'LIVE',
          provider: 'MANUAL_UPI',
          label: input.label,
          upiId: input.upi_id,
          payeeName: input.payee_name,
          dailyLimitPaise: input.daily_limit == null ? null : rupeesToPaise(input.daily_limit),
          isDefault: makeDefault,
        },
      });
    });
    return this.toApi(account);
  }

  async list(merchantId: string) {
    const accounts = await this.prisma.paymentAccount.findMany({
      where: { merchantId },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
    });
    return accounts.map((account) => this.toApi(account));
  }

  async update(merchantId: string, id: string, input: UpdatePaymentAccountInput) {
    const account = await this.prisma.$transaction(async (tx) => {
      const current = await tx.paymentAccount.findFirst({ where: { id, merchantId } });
      if (!current) throw new NotFoundException('Payment account not found.');

      if (input.is_default) await this.clearDefault(tx, merchantId);

      return tx.paymentAccount.update({
        where: { id },
        data: {
          label: input.label,
          active: input.active,
          isDefault: input.is_default ? true : undefined,
          dailyLimitPaise:
            input.daily_limit === undefined
              ? undefined
              : input.daily_limit === null
                ? null
                : rupeesToPaise(input.daily_limit),
        },
      });
    });
    return this.toApi(account);
  }

  private clearDefault(tx: Prisma.TransactionClient, merchantId: string) {
    return tx.paymentAccount.updateMany({
      where: { merchantId, isDefault: true },
      data: { isDefault: false },
    });
  }

  private toApi(account: PaymentAccount) {
    return {
      id: account.id,
      provider: account.provider.toLowerCase(),
      label: account.label,
      upi_id: account.upiId,
      payee_name: account.payeeName,
      daily_limit: account.dailyLimitPaise == null ? null : paiseToRupees(account.dailyLimitPaise),
      is_default: account.isDefault,
      active: account.active,
      created_at: account.createdAt,
    };
  }
}
