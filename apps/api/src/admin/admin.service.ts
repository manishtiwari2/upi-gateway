import { Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import type { MerchantStatus, Prisma } from '@prisma/client';
import type { AdminAuditQuery, AdminMerchantsQuery, PlanId } from '@upi/shared';
import type { AuthUser } from '../auth/auth.types';
import { hasVerifiedOwner } from '../auth/verified-owner';
import { startOfIstDate, startOfNextIstDate } from '../common/time';
import { PlanService } from '../plans/plan.service';
import { PrismaService } from '../prisma/prisma.service';

const STATUS: Record<string, MerchantStatus> = {
  pending_review: 'PENDING_REVIEW',
  active: 'ACTIVE',
  suspended: 'SUSPENDED',
};

type MerchantWithPeople = Prisma.MerchantGetPayload<{
  include: { subscription: true; members: { include: { user: true } } };
}>;

/** What an admin sees of a merchant in a list: who owns it, whether they verified, which plan. */
function summarise(merchant: MerchantWithPeople) {
  const owners = merchant.members.filter((m) => m.role === 'OWNER');
  return {
    id: merchant.id,
    name: merchant.name,
    status: merchant.status.toLowerCase(),
    plan: planName(merchant.subscription?.plan),
    owner_email: owners[0]?.user.email ?? null,
    owner_email_verified: owners.some((m) => m.user.emailVerified !== null),
    member_count: merchant.members.length,
    created_at: merchant.createdAt,
  };
}

const planName = (plan: string | undefined) => plan ?? 'free';

/** Platform-admin operations. Every change writes an AuditLog row in the same transaction. */
@Injectable()
export class AdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly plans: PlanService,
  ) {}

  async listMerchants(query: AdminMerchantsQuery) {
    const where: Prisma.MerchantWhereInput = {
      ...(query.status ? { status: STATUS[query.status] } : {}),
      ...(query.q
        ? {
            OR: [
              { name: { contains: query.q, mode: 'insensitive' } },
              { id: query.q },
              { members: { some: { role: 'OWNER', user: { email: { contains: query.q, mode: 'insensitive' } } } } },
            ],
          }
        : {}),
    };

    if (query.cursor && !(await this.prisma.merchant.findUnique({ where: { id: query.cursor } }))) {
      throw new NotFoundException('Cursor not found.');
    }

    const rows = await this.prisma.merchant.findMany({
      where,
      include: { subscription: true, members: { include: { user: true }, orderBy: { createdAt: 'asc' } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
    });
    const hasMore = rows.length > query.limit;
    const page = hasMore ? rows.slice(0, query.limit) : rows;
    return { data: page.map(summarise), next_cursor: hasMore ? page[page.length - 1].id : null };
  }

  async getMerchant(id: string) {
    const merchant = await this.prisma.merchant.findUnique({
      where: { id },
      include: { subscription: true, members: { include: { user: true }, orderBy: { createdAt: 'asc' } } },
    });
    if (!merchant) throw new NotFoundException('Merchant not found.');

    const [summary, recent] = await Promise.all([
      this.plans.summary(id),
      this.prisma.auditLog.findMany({
        where: { targetType: 'merchant', targetId: id },
        orderBy: { createdAt: 'desc' },
        take: 20,
      }),
    ]);
    return {
      ...summarise(merchant),
      plan_details: summary,
      members: merchant.members.map((m) => ({
        user_id: m.userId,
        name: m.user.name,
        email: m.user.email,
        role: m.role.toLowerCase(),
        email_verified: m.user.emailVerified !== null,
        two_factor_enabled: m.user.totpEnabledAt !== null,
      })),
      recent_activity: recent.map(toAuditResponse),
    };
  }

  /** Approve needs a verified owner email; both need a reason, which is kept in the audit log. */
  async setStatus(admin: AuthUser, id: string, status: MerchantStatus, reason: string, ip?: string) {
    const action = status === 'ACTIVE' ? 'merchant.approve' : 'merchant.suspend';
    const merchant = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Merchant" WHERE id = ${id} FOR UPDATE`;
      const existing = await tx.merchant.findUnique({ where: { id } });
      if (!existing) throw new NotFoundException('Merchant not found.');
      if (status === 'ACTIVE' && !(await hasVerifiedOwner(tx, id))) {
        throw new UnprocessableEntityException('The merchant owner must verify their email address before approval.');
      }

      await tx.auditLog.create({
        data: {
          actorId: admin.userId,
          actorEmail: admin.email,
          action,
          targetType: 'merchant',
          targetId: id,
          metadata: { from: existing.status, to: status, reason },
          ip,
        },
      });
      return tx.merchant.update({ where: { id }, data: { status } });
    });
    return { id: merchant.id, status: merchant.status.toLowerCase() };
  }

  /** Sets the plan (no payment is collected yet), with a reason. Nothing is written, or audited, when the plan does not change. */
  async changePlan(admin: AuthUser, id: string, plan: PlanId, reason: string, ip?: string) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Merchant" WHERE id = ${id} FOR UPDATE`;
      if (!(await tx.merchant.findUnique({ where: { id } }))) throw new NotFoundException('Merchant not found.');

      const current = await tx.subscription.findUnique({ where: { merchantId: id } });
      const from = current?.plan ?? 'free';
      if (from !== plan) {
        await tx.subscription.upsert({
          where: { merchantId: id },
          create: { merchantId: id, plan, periodStart: new Date(), periodEnd: new Date() },
          update: { plan },
        });
        await tx.auditLog.create({
          data: {
            actorId: admin.userId,
            actorEmail: admin.email,
            action: 'merchant.plan_change',
            targetType: 'merchant',
            targetId: id,
            metadata: { from, to: plan, reason },
            ip,
          },
        });
      }
      return { id, plan, previous_plan: from };
    });
  }

  async auditLogs(query: AdminAuditQuery) {
    const where: Prisma.AuditLogWhereInput = {
      ...(query.action
        ? query.action.endsWith('.')
          ? { action: { startsWith: query.action } }
          : { action: query.action }
        : {}),
      ...(query.target_type ? { targetType: query.target_type } : {}),
      ...(query.target_id ? { targetId: query.target_id } : {}),
      ...(query.actor ? { actorEmail: { contains: query.actor, mode: 'insensitive' } } : {}),
      ...(query.from || query.to
        ? {
            createdAt: {
              ...(query.from ? { gte: startOfIstDate(query.from) } : {}),
              ...(query.to ? { lt: startOfNextIstDate(query.to) } : {}),
            },
          }
        : {}),
    };

    if (query.cursor && !(await this.prisma.auditLog.findUnique({ where: { id: query.cursor } }))) {
      throw new NotFoundException('Cursor not found.');
    }
    const rows = await this.prisma.auditLog.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
    });
    const hasMore = rows.length > query.limit;
    const page = hasMore ? rows.slice(0, query.limit) : rows;
    return { data: page.map(toAuditResponse), next_cursor: hasMore ? page[page.length - 1].id : null };
  }
}

function toAuditResponse(row: Prisma.AuditLogGetPayload<object>) {
  return {
    id: row.id,
    created_at: row.createdAt,
    actor_id: row.actorId,
    actor_email: row.actorEmail,
    action: row.action,
    target_type: row.targetType,
    target_id: row.targetId,
    metadata: row.metadata,
    ip: row.ip,
  };
}
