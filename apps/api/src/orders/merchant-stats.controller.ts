import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { environmentQuerySchema, paiseToRupees, type EnvironmentQuery } from '@upi/shared';
import type { AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators';
import { SessionAuthGuard } from '../auth/session-auth.guard';
import { startOfIstDay, startOfIstMonth } from '../common/time';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { PrismaService } from '../prisma/prisma.service';
import { openPendingWhere } from './orders.service';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Numbers for the dashboard overview. Every role can see them (they are the same orders it can already list). */
@Controller('merchant/stats')
@UseGuards(SessionAuthGuard)
export class MerchantStatsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async stats(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(environmentQuerySchema)) query: EnvironmentQuery,
  ) {
    const environment = query.environment === 'live' ? 'LIVE' : 'SANDBOX';
    const scope = { merchantId: user.merchantId, environment } as const;
    const now = new Date();
    const dayStart = startOfIstDay(now);
    const monthStart = startOfIstMonth(now);

    const paid = (from: Date, to?: Date) =>
      this.prisma.order.aggregate({
        where: { ...scope, status: 'PAID', paidAt: { gte: from, ...(to ? { lt: to } : {}) } },
        _count: { _all: true },
        _sum: { amountPaise: true },
      });

    const [today, month, pending, awaitingReview, failedWebhooks] = await Promise.all([
      paid(dayStart, new Date(dayStart.getTime() + DAY_MS)),
      paid(monthStart),
      this.prisma.order.count({ where: { ...scope, ...openPendingWhere(now) } }),
      this.prisma.order.count({ where: { ...scope, status: 'PENDING', customerUtr: { not: null } } }),
      this.prisma.webhookOutbox.count({
        where: { status: 'FAILED', endpoint: { merchantId: user.merchantId, environment } },
      }),
    ]);

    const money = (sum: bigint | null) => {
      const paise = sum ?? 0n;
      return { amount_paise: paise.toString(), amount: paiseToRupees(paise) };
    };
    return {
      environment: query.environment,
      paid_today: { count: today._count._all, ...money(today._sum.amountPaise) },
      paid_this_month: { count: month._count._all, ...money(month._sum.amountPaise) },
      pending_orders: pending,
      awaiting_utr_review: awaitingReview,
      failed_webhook_events: failedWebhooks,
      as_of: now,
    };
  }
}
