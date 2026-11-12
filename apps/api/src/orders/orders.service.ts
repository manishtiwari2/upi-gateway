import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Environment, Merchant, Order, PaymentAccount, Prisma } from '@prisma/client';
import { rupeesToPaise, type CreateOrderInput, type ListOrdersQuery } from '@upi/shared';
import { randomInt } from 'node:crypto';
import { randomReference } from '../common/crypto';
import { isUniqueViolation } from '../common/prisma-errors';
import { startOfIstDate, startOfIstDay, startOfNextIstDate } from '../common/time';
import { PlanService } from '../plans/plan.service';
import { PrismaService } from '../prisma/prisma.service';
import { ProviderGatewayService } from '../providers/provider-gateway.service';
import { WebhookEventsService } from '../webhooks/webhook-events.service';
import type { ApiClient } from './api-key.guard';

export type OrderWithAccount = Order & { paymentAccount: PaymentAccount | null };

/** Which merchant and environment a lookup is limited to. */
export interface OrderScope {
  merchantId: string;
  environment: Environment;
}

export const scopeOf = (client: ApiClient): OrderScope => ({
  merchantId: client.merchant.id,
  environment: client.environment,
});

/**
 * Pending orders that still hold a slot: not yet due, or due but waiting for
 * the merchant to review a UTR the customer submitted.
 */
export function openPendingWhere(now: Date): Prisma.OrderWhereInput {
  return { status: 'PENDING', OR: [{ expiresAt: { gt: now } }, { customerUtr: { not: null } }] };
}

@Injectable()
export class OrdersService {
  private readonly expiryMinutes: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly gateway: ProviderGatewayService,
    private readonly webhooks: WebhookEventsService,
    private readonly plans: PlanService,
    config: ConfigService,
  ) {
    this.expiryMinutes = Math.max(1, Number(config.get('ORDER_EXPIRY_MINUTES') ?? 15));
  }

  async create(client: ApiClient, input: CreateOrderInput): Promise<OrderWithAccount> {
    const { merchant, environment } = client;
    const amountPaise = rupeesToPaise(input.amount);

    if (input.redirect_url) this.assertRedirectAllowed(merchant, input.redirect_url);
    if (environment === 'SANDBOX' && input.payment_account_id) {
      throw new BadRequestException('payment_account_id is not used for sandbox orders.');
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
        // One order creation at a time per merchant, so daily-limit checks
        // cannot race each other.
        await tx.$queryRaw`SELECT id FROM "Merchant" WHERE id = ${merchant.id} FOR UPDATE`;
        // Same lock, so two orders created at once at the monthly limit cannot both get in.
        if (environment === 'LIVE') await this.plans.assertCanCreateLiveOrder(tx, merchant.id);

        const account =
          environment === 'LIVE'
            ? await this.resolveAccount(tx, merchant, amountPaise, input.payment_account_id)
            : null;

        const orderNo = (environment === 'LIVE' ? 'ORD' : 'TST') + randomReference(16);
        return tx.order.create({
          data: {
            orderNo,
            merchantId: merchant.id,
            paymentAccountId: account?.id,
            environment,
            clientOrderId: input.client_order_id,
            amountPaise,
            customerName: input.customer_name,
            customerEmail: input.customer_email,
            customerMobile: input.customer_mobile,
            note: input.note,
            redirectUrl: input.redirect_url,
            expiresAt: new Date(Date.now() + this.expiryMinutes * 60_000),
          },
          include: { paymentAccount: true },
        });
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException('client_order_id has already been used.');
      }
      throw error;
    }
  }

  /** Looks up by our order_no first, then by the merchant's client_order_id. */
  async find(scope: OrderScope, ref: string): Promise<OrderWithAccount> {
    const order =
      (await this.prisma.order.findFirst({ where: { ...scope, orderNo: ref }, include: { paymentAccount: true } })) ??
      (await this.prisma.order.findFirst({
        where: { ...scope, clientOrderId: ref },
        include: { paymentAccount: true },
      }));
    if (!order) throw new NotFoundException('Order not found.');
    return this.expireIfDue(order);
  }

  async list(
    scope: OrderScope,
    query: ListOrdersQuery & { awaiting_review?: boolean; q?: string; from?: string; to?: string },
  ) {
    const where: Prisma.OrderWhereInput = {
      ...scope,
      ...(query.status ? { status: query.status.toUpperCase() as Order['status'] } : {}),
      ...(query.awaiting_review === true ? { status: 'PENDING', customerUtr: { not: null } } : {}),
      ...(query.awaiting_review === false ? { customerUtr: null } : {}),
      ...(query.from || query.to
        ? {
            createdAt: {
              ...(query.from ? { gte: startOfIstDate(query.from) } : {}),
              ...(query.to ? { lt: startOfNextIstDate(query.to) } : {}),
            },
          }
        : {}),
      // Order numbers are upper case; the merchant's own ids are matched from the start, ignoring case.
      ...(query.q
        ? {
            OR: [
              { orderNo: { startsWith: query.q.toUpperCase() } },
              { clientOrderId: { startsWith: query.q, mode: 'insensitive' as const } },
              { utr: query.q },
              { customerUtr: query.q },
            ],
          }
        : {}),
    };

    if (query.cursor) {
      const cursorOrder = await this.prisma.order.findFirst({ where: { ...scope, id: query.cursor } });
      if (!cursorOrder) throw new BadRequestException('Invalid cursor.');
    }

    const rows = await this.prisma.order.findMany({
      where,
      include: { paymentAccount: true },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
    });

    const hasMore = rows.length > query.limit;
    const page = hasMore ? rows.slice(0, query.limit) : rows;
    return { orders: page, nextCursor: hasMore ? page[page.length - 1].id : null };
  }

  async cancel(scope: OrderScope, ref: string): Promise<OrderWithAccount> {
    const order = await this.find(scope, ref);
    // A customer may be paying on the gateway right now: ask first, so a paid order is never cancelled.
    if (order.status === 'PENDING') await this.gateway.confirmNow(order);
    if (order.status === 'PENDING' && order.customerUtr) {
      throw new ConflictException('The customer submitted a UTR for this order. Approve or reject it first.');
    }
    const { count } = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${order.id} FOR UPDATE`;
      const result = await tx.order.updateMany({
        where: { id: order.id, status: 'PENDING', customerUtr: null, expiresAt: { gt: new Date() } },
        data: { status: 'CANCELLED' },
      });
      if (result.count === 1) await this.webhooks.record(tx, { type: 'order.cancelled', orderId: order.id });
      return result;
    });
    const current = await this.expireIfDue(
      await this.prisma.order.findUniqueOrThrow({ where: { id: order.id }, include: { paymentAccount: true } }),
    );
    if (count === 0) {
      throw new ConflictException(
        `Only pending orders can be cancelled. This order is ${current.status.toLowerCase()}.`,
      );
    }
    return current;
  }

  /**
   * Marks one pending order expired if its time is up. Orders waiting for UTR
   * review never expire on time alone. Safe to call concurrently.
   */
  async expireIfDue(order: OrderWithAccount): Promise<OrderWithAccount> {
    if (order.status !== 'PENDING' || order.customerUtr || order.expiresAt > new Date()) return order;
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${order.id} FOR UPDATE`;
      const result = await tx.order.updateMany({
        where: { id: order.id, status: 'PENDING', customerUtr: null, expiresAt: { lte: new Date() } },
        data: { status: 'EXPIRED' },
      });
      if (result.count === 1) await this.webhooks.record(tx, { type: 'order.expired', orderId: order.id });
    });
    return this.prisma.order.findUniqueOrThrow({ where: { id: order.id }, include: { paymentAccount: true } });
  }

  private async resolveAccount(
    tx: Prisma.TransactionClient,
    merchant: Merchant,
    amountPaise: bigint,
    explicitId?: string,
  ): Promise<PaymentAccount> {
    const accounts = await tx.paymentAccount.findMany({
      where: {
        merchantId: merchant.id,
        environment: 'LIVE',
        active: true,
        ...(explicitId ? { id: explicitId } : {}),
      },
    });

    if (accounts.length === 0) {
      throw new UnprocessableEntityException(
        explicitId
          ? 'This payment account does not exist or is inactive.'
          : 'Add an active payment account before creating live orders.',
      );
    }

    const now = new Date();
    const usage = await tx.order.groupBy({
      by: ['paymentAccountId'],
      where: {
        paymentAccountId: { in: accounts.map((a) => a.id) },
        createdAt: { gte: startOfIstDay(now) },
        OR: [{ status: 'PAID' }, openPendingWhere(now)],
      },
      _sum: { amountPaise: true },
    });
    const usedBy = new Map(usage.map((row) => [row.paymentAccountId, row._sum.amountPaise ?? 0n]));

    const available = accounts.filter(
      (a) => a.dailyLimitPaise == null || (usedBy.get(a.id) ?? 0n) + amountPaise <= a.dailyLimitPaise,
    );

    if (available.length === 0) {
      throw new UnprocessableEntityException(
        explicitId
          ? 'This payment account has reached its daily limit for this amount.'
          : 'All payment accounts have reached their daily limit for this amount.',
      );
    }

    if (merchant.rotationMode === 'RANDOM') {
      return available[randomInt(available.length)];
    }
    return available.sort(
      (a, b) => Number(b.isDefault) - Number(a.isDefault) || a.createdAt.getTime() - b.createdAt.getTime(),
    )[0];
  }

  private assertRedirectAllowed(merchant: Merchant, url: string): void {
    const allowed = merchant.allowedRedirectDomains;
    if (allowed.length === 0) {
      throw new BadRequestException('Redirect URLs are not enabled. Add allowed domains in your settings first.');
    }
    const host = new URL(url).hostname.toLowerCase();
    if (!allowed.some((domain) => host === domain || host.endsWith(`.${domain}`))) {
      throw new BadRequestException('The redirect URL domain is not in your allowed domains.');
    }
  }
}
