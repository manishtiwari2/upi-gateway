import { Injectable, UnprocessableEntityException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { startOfIstMonth, startOfNextIstMonth } from '../common/time';
import { PrismaService } from '../prisma/prisma.service';
import { planFromName, type Plan } from './plans';

type Db = PrismaService | Prisma.TransactionClient;

export type LimitKind = 'live_orders_per_month' | 'webhook_endpoints' | 'team_members' | 'payment_accounts';

export interface Usage {
  liveOrdersThisMonth: number;
  webhookEndpoints: number;
  /** Members plus invites that are still open. */
  teamMembers: number;
  activePaymentAccounts: number;
}

/**
 * What a merchant's plan allows, and how much it has used.
 *
 * The `assert*` methods are meant to be called inside the transaction that creates the thing, AFTER taking the
 * merchant row lock (`SELECT ... FOR UPDATE`). Everything that adds to a limit takes that same lock, so two
 * parallel requests at the limit cannot both pass: the second one sees the first one's row.
 */
@Injectable()
export class PlanService {
  constructor(private readonly prisma: PrismaService) {}

  async planOf(merchantId: string, db: Db = this.prisma): Promise<Plan> {
    const subscription = await db.subscription.findUnique({ where: { merchantId } });
    return planFromName(subscription?.plan);
  }

  async usage(merchantId: string, db: Db = this.prisma): Promise<Usage> {
    const now = new Date();
    const [liveOrders, endpoints, members, openInvites, accounts] = await Promise.all([
      db.order.count({ where: { merchantId, environment: 'LIVE', createdAt: { gte: startOfIstMonth(now) } } }),
      db.webhookEndpoint.count({ where: { merchantId } }),
      db.membership.count({ where: { merchantId } }),
      db.merchantInvite.count({ where: { merchantId, acceptedAt: null, revokedAt: null, expiresAt: { gt: now } } }),
      db.paymentAccount.count({ where: { merchantId, active: true } }),
    ]);
    return {
      liveOrdersThisMonth: liveOrders,
      webhookEndpoints: endpoints,
      teamMembers: members + openInvites,
      activePaymentAccounts: accounts,
    };
  }

  /** Everything the plan page shows. */
  async summary(merchantId: string) {
    const [plan, usage] = await Promise.all([this.planOf(merchantId), this.usage(merchantId)]);
    const now = new Date();
    return {
      plan: plan.id,
      name: plan.name,
      limits: {
        live_orders_per_month: plan.limits.liveOrdersPerMonth,
        webhook_endpoints: plan.limits.webhookEndpoints,
        team_members: plan.limits.teamMembers,
        payment_accounts: plan.limits.paymentAccounts,
      },
      usage: {
        live_orders_this_month: usage.liveOrdersThisMonth,
        webhook_endpoints: usage.webhookEndpoints,
        team_members: usage.teamMembers,
        payment_accounts: usage.activePaymentAccounts,
      },
      period: { start: startOfIstMonth(now), end: startOfNextIstMonth(now) },
    };
  }

  async assertCanCreateLiveOrder(tx: Prisma.TransactionClient, merchantId: string): Promise<void> {
    const plan = await this.planOf(merchantId, tx);
    const used = await tx.order.count({
      where: { merchantId, environment: 'LIVE', createdAt: { gte: startOfIstMonth() } },
    });
    this.check(
      plan,
      'live_orders_per_month',
      used,
      plan.limits.liveOrdersPerMonth,
      (limit) =>
        `Your ${plan.name} plan allows ${limit} live orders per month, and this month's are used up. Sandbox orders still work. Ask for a plan upgrade to create more.`,
    );
  }

  async assertCanAddWebhookEndpoint(tx: Prisma.TransactionClient, merchantId: string): Promise<void> {
    const plan = await this.planOf(merchantId, tx);
    const used = await tx.webhookEndpoint.count({ where: { merchantId } });
    this.check(
      plan,
      'webhook_endpoints',
      used,
      plan.limits.webhookEndpoints,
      (limit) =>
        `Your ${plan.name} plan allows ${limit} webhook endpoint${limit === 1 ? '' : 's'} in total (live and sandbox together). Delete one or ask for a plan upgrade.`,
    );
  }

  /** `invite`: a new invite takes a seat. `accept`: only people who already joined count (their invite is spent). */
  async assertCanAddTeamMember(
    tx: Prisma.TransactionClient,
    merchantId: string,
    kind: 'invite' | 'accept',
  ): Promise<void> {
    const plan = await this.planOf(merchantId, tx);
    const members = await tx.membership.count({ where: { merchantId } });
    const open =
      kind === 'invite'
        ? await tx.merchantInvite.count({
            where: { merchantId, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
          })
        : 0;
    this.check(
      plan,
      'team_members',
      members + open,
      plan.limits.teamMembers,
      (limit) =>
        `Your ${plan.name} plan allows ${limit} team member${limit === 1 ? '' : 's'}, counting people invited but not yet joined. Remove someone or ask for a plan upgrade.`,
    );
  }

  async assertCanActivatePaymentAccount(tx: Prisma.TransactionClient, merchantId: string): Promise<void> {
    const plan = await this.planOf(merchantId, tx);
    const used = await tx.paymentAccount.count({ where: { merchantId, active: true } });
    this.check(
      plan,
      'payment_accounts',
      used,
      plan.limits.paymentAccounts,
      (limit) =>
        `Your ${plan.name} plan allows ${limit} active payment account${limit === 1 ? '' : 's'}. Deactivate one or ask for a plan upgrade.`,
    );
  }

  private check(plan: Plan, kind: LimitKind, used: number, limit: number, message: (limit: number) => string): void {
    if (used < limit) return;
    throw new UnprocessableEntityException({
      statusCode: 422,
      error: 'Unprocessable Entity',
      code: 'plan_limit_reached',
      limit: kind,
      plan: plan.id,
      message: message(limit),
    });
  }
}
