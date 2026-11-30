import { Injectable, Logger, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import type { Order, Prisma, Refund } from '@prisma/client';
import { formatPaise, rupeesToPaise, type CreateRefundInput } from '@upi/shared';
import type { ApiClient } from '../orders/api-key.guard';
import { scopeOf, type OrderScope } from '../orders/orders.service';
import { PrismaService } from '../prisma/prisma.service';
import { assertMerchantNotSuspended } from '../merchant/merchant-status';
import type { ProviderRefundRequest, ProviderRefundResult } from '../providers/payment-provider';
import { ProviderError, describeError } from '../providers/provider-error';
import { ProviderGatewayService } from '../providers/provider-gateway.service';
import { WebhookEventsService } from '../webhooks/webhook-events.service';

export type RefundWithOrder = Refund & { order: { orderNo: string } };

/** Who is asking for a refund and where to look for the order: an API key, or a signed-in dashboard user. */
export interface RefundCaller {
  scope: OrderScope;
  /** Written to the audit log of the refund request. */
  actor: { actorId?: string; actorEmail: string };
}

export const callerFromApiClient = (client: ApiClient): RefundCaller => ({
  scope: scopeOf(client),
  actor: { actorEmail: `api-key:${client.apiKeyId}` },
});
type RefundContext = ReturnType<ProviderGatewayService['context']>;

/** Open refunds are asked about this often during their first hour, then less often. */
export const REFUND_CHECK_INTERVAL_MS = 60_000;
export const REFUND_CHECK_OLD_INTERVAL_MS = 15 * 60_000;
export const REFUND_RECENT_MS = 60 * 60_000;
/** A refund request we never managed to send is retried after this long (a request in flight must not be doubled). */
const UNSENT_GRACE_MS = 30_000;
/** A refund the provider positively has no record of is sent again after this long (same refund id). */
const RESEND_AFTER_MS = 5 * 60_000;
/** The provider is asked to create a refund at most this many times; after that a human decides. */
export const MAX_SEND_ATTEMPTS = 3;
/** An open refund older than this raises an alert for a human to look at. It is never failed automatically. */
const STUCK_AFTER_MS = 24 * 60 * 60_000;
/**
 * Refunds per order. Keeps one payment's refund list within the first page every provider returns when we look a
 * refund up (Razorpay lists 10 by default), so a lookup never misses one of ours.
 */
export const MAX_REFUNDS_PER_ORDER = 10;
/** HTTP answers to a refund request that look like a refusal. Believed only after a lookup finds no such refund. */
const REFUSAL_STATUSES = new Set([400, 409, 422]);

/**
 * Refunds of gateway payments. We never hold the money: the refund is made by the provider out of the merchant's
 * own provider balance, and we only ask for it and track the answer.
 *
 * Safety rules, in order of importance:
 *  1. One refund per (order, client_refund_id). The same id again returns the same refund, never a second one.
 *  2. Pending and processed refunds together never exceed the order amount. Checked under the order row lock.
 *  3. The provider is called outside any lock, and the first call is claimed once (conditional `sentAt`). After a
 *     timeout or error the outcome is unknown: the refund stays PENDING and counted, and the reconcile job LOOKS
 *     it up before doing anything else.
 *  4. A refund is sent again only after the provider positively says "no such refund" (`notFound`), at most
 *     MAX_SEND_ATTEMPTS times, always with the same refund id. An outage, a throttle or a vague answer is not
 *     "not found".
 *  5. A refusal is only believed after a lookup: answers like "duplicate" or "already in progress" look like
 *     refusals but mean the refund exists. Only an explicit "failed" (or a refusal confirmed by a lookup that finds
 *     nothing) frees the amount; freeing it wrongly would let the merchant refund twice.
 *  6. PROCESSED and FAILED are final (conditional updates on status = PENDING).
 */
@Injectable()
export class RefundsService {
  private readonly logger = new Logger(RefundsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly gateway: ProviderGatewayService,
    private readonly webhooks: WebhookEventsService,
  ) {}

  // ── API ────────────────────────────────────────────────────────────────────
  async create(
    caller: RefundCaller,
    orderRef: string,
    input: CreateRefundInput,
    ip?: string,
  ): Promise<{ refund: RefundWithOrder; replayed: boolean }> {
    const amountPaise = rupeesToPaise(input.amount);
    const scope = caller.scope;
    const found = await this.findOrder(scope, orderRef);

    const result = await this.prisma.$transaction(async (tx) => {
      await assertMerchantNotSuspended(tx, scope.merchantId);
      await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${found.id} FOR UPDATE`;
      const order = await tx.order.findUniqueOrThrow({ where: { id: found.id }, include: { paymentAccount: true } });

      // The same refund reference again: the same refund, if it is the same request.
      const existing = await tx.refund.findUnique({
        where: { orderId_idempotencyKey: { orderId: order.id, idempotencyKey: input.client_refund_id } },
        include: { order: { select: { orderNo: true } } },
      });
      if (existing) {
        if (existing.amountPaise !== amountPaise) {
          throw new UnprocessableEntityException('This client_refund_id was already used with a different amount.');
        }
        return { refund: existing, replayed: true };
      }

      if (order.environment !== 'LIVE') throw new UnprocessableEntityException('Sandbox orders cannot be refunded.');
      if (order.status !== 'PAID') throw new UnprocessableEntityException('Only paid orders can be refunded.');
      if (!this.gateway.isGatewayOrder(order) || !order.providerTxnId) {
        throw new UnprocessableEntityException(
          'Only payments made through a payment gateway can be refunded here. Pay UPI payments back directly.',
        );
      }

      if ((await tx.refund.count({ where: { orderId: order.id } })) >= MAX_REFUNDS_PER_ORDER) {
        throw new UnprocessableEntityException(`An order can have at most ${MAX_REFUNDS_PER_ORDER} refunds.`);
      }
      // Pending refunds count as already spent: they may well be processed.
      const spent = await tx.refund.aggregate({
        where: { orderId: order.id, status: { in: ['PENDING', 'PROCESSED'] } },
        _sum: { amountPaise: true },
      });
      const refundable = order.amountPaise - (spent._sum.amountPaise ?? 0n);
      if (amountPaise > refundable) {
        throw new UnprocessableEntityException(
          `The refund is more than what is left to refund on this order (${formatPaise(refundable < 0n ? 0n : refundable)}).`,
        );
      }

      const refund = await tx.refund.create({
        data: {
          orderId: order.id,
          amountPaise,
          reason: input.reason,
          idempotencyKey: input.client_refund_id,
        },
        include: { order: { select: { orderNo: true } } },
      });
      await tx.auditLog.create({
        data: {
          actorId: caller.actor.actorId,
          actorEmail: caller.actor.actorEmail,
          action: 'refund.requested',
          targetType: 'refund',
          targetId: refund.id,
          ip,
          metadata: {
            merchantId: order.merchantId,
            environment: order.environment,
            orderNo: order.orderNo,
            amountPaise: amountPaise.toString(),
            clientRefundId: input.client_refund_id,
          },
        },
      });
      await this.webhooks.record(tx, { type: 'refund.created', refundId: refund.id });
      return { refund, replayed: false };
    });

    // A repeat of a request whose first send never happened is sent now (once: see `send`).
    if (!result.replayed || result.refund.sentAt === null) await this.send(result.refund.id);
    return { refund: await this.load(result.refund.id), replayed: result.replayed };
  }

  async list(scope: OrderScope, orderRef: string): Promise<RefundWithOrder[]> {
    const order = await this.findOrder(scope, orderRef);
    return this.prisma.refund.findMany({
      where: { orderId: order.id },
      orderBy: { createdAt: 'asc' },
      include: { order: { select: { orderNo: true } } },
    });
  }

  async find(scope: OrderScope, refundId: string): Promise<RefundWithOrder> {
    const refund = await this.prisma.refund.findFirst({
      where: { id: refundId, order: { merchantId: scope.merchantId, environment: scope.environment } },
      include: { order: { select: { orderNo: true } } },
    });
    if (!refund) throw new NotFoundException('Refund not found.');
    return refund;
  }

  private async findOrder(scope: OrderScope, ref: string) {
    const order =
      (await this.prisma.order.findFirst({ where: { ...scope, orderNo: ref }, select: { id: true } })) ??
      (await this.prisma.order.findFirst({ where: { ...scope, clientOrderId: ref }, select: { id: true } }));
    if (!order) throw new NotFoundException('Order not found.'); // also for other merchants' orders
    return order;
  }

  private load(id: string): Promise<RefundWithOrder> {
    return this.prisma.refund.findUniqueOrThrow({ where: { id }, include: { order: { select: { orderNo: true } } } });
  }

  // ── Talking to the provider ────────────────────────────────────────────────
  /** The first provider call for a refund. Only one caller ever gets past the claim. Never throws. */
  private async send(refundId: string): Promise<void> {
    const claimed = await this.prisma.refund.updateMany({
      where: { id: refundId, status: 'PENDING', sentAt: null },
      data: { sentAt: new Date(), attempts: { increment: 1 } },
    });
    if (claimed.count === 0) return;
    await this.callProvider(refundId, 'refund');
  }

  /**
   * Calls the provider about a refund and applies a clear answer. An error means "outcome unknown" and changes
   * nothing. Returns the answer that was applied or seen, or null when there was none. Never throws.
   */
  private async callProvider(refundId: string, action: 'refund' | 'check'): Promise<ProviderRefundResult | null> {
    try {
      const refund = await this.prisma.refund.findUniqueOrThrow({ where: { id: refundId } });
      if (refund.status !== 'PENDING') return null;
      const order = await this.prisma.order.findUniqueOrThrow({
        where: { id: refund.orderId },
        include: { paymentAccount: true },
      });
      const ctx = this.gateway.context(order);
      const request: ProviderRefundRequest = { id: refund.id, amountPaise: refund.amountPaise, reason: refund.reason };
      const result =
        action === 'check'
          ? await ctx.provider.checkRefund(ctx.providerOrder, request, ctx.account)
          : await this.sendRefund(ctx, request);
      await this.apply(refund, order, result);
      return result;
    } catch (error) {
      // Name only: provider error text may contain request details.
      this.logger.warn(`Refund ${action} for ${refundId} gave no answer: ${describeError(error)}`);
      return null;
    }
  }

  /**
   * Asks the provider to create the refund. A "failed" answer, or an HTTP error that looks like a refusal, is only
   * believed after a lookup: duplicate / already-in-progress answers look like refusals but mean the refund exists.
   * Throws when the outcome is unknown (timeouts, outages, a lookup that cannot be made).
   */
  private async sendRefund(ctx: RefundContext, request: ProviderRefundRequest): Promise<ProviderRefundResult> {
    let answer: ProviderRefundResult;
    try {
      answer = await ctx.provider.refund(ctx.providerOrder, request, ctx.account);
    } catch (error) {
      const refusal =
        error instanceof ProviderError && error.kind === 'http' && REFUSAL_STATUSES.has(error.status ?? 0);
      if (!refusal) throw error; // unknown outcome
      answer = { status: 'failed', providerRefundId: null, raw: {} };
    }
    if (answer.status !== 'failed') return answer;

    const lookup = await ctx.provider.checkRefund(ctx.providerOrder, request, ctx.account);
    // Nothing at the provider: the refusal is real. Anything else is what the provider actually holds.
    return lookup.notFound === true ? answer : lookup;
  }

  /** Records a provider answer. Only a PENDING refund changes; final states stay as they are. */
  private async apply(
    refund: Refund,
    order: Pick<Order, 'merchantId' | 'environment'>,
    result: ProviderRefundResult,
  ): Promise<void> {
    if (result.status === 'pending') {
      if (result.providerRefundId) {
        await this.prisma.refund.updateMany({
          where: { id: refund.id, status: 'PENDING', providerRefundId: null },
          data: { providerRefundId: result.providerRefundId },
        });
      }
      return;
    }
    const status = result.status === 'processed' ? 'PROCESSED' : 'FAILED';
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.refund.updateMany({
        where: { id: refund.id, status: 'PENDING' },
        data: { status, providerRefundId: result.providerRefundId ?? undefined },
      });
      if (count === 0) return;
      await tx.auditLog.create({
        data: {
          actorEmail: 'system:provider',
          action: status === 'PROCESSED' ? 'refund.processed' : 'refund.failed',
          targetType: 'refund',
          targetId: refund.id,
          metadata: {
            merchantId: order.merchantId,
            environment: order.environment,
            orderId: refund.orderId,
            amountPaise: refund.amountPaise.toString(),
            providerRefundId: result.providerRefundId,
          },
        },
      });
      await this.webhooks.record(tx, {
        type: status === 'PROCESSED' ? 'refund.processed' : 'refund.failed',
        refundId: refund.id,
      });
    });
  }

  // ── Reconcile (called by the background job) ───────────────────────────────
  /**
   * One look at an open refund: send it if it never went out, otherwise ask the provider, and send it again only
   * if the provider positively has no record of it. Only one caller per refund per interval gets through
   * (conditional update on `lastCheckedAt`), so several API instances can run the job. Never throws.
   */
  async reconcile(refund: Refund, now: Date = new Date()): Promise<void> {
    try {
      const recent = now.getTime() - refund.createdAt.getTime() < REFUND_RECENT_MS;
      const interval = recent ? REFUND_CHECK_INTERVAL_MS : REFUND_CHECK_OLD_INTERVAL_MS;
      const gate = await this.prisma.refund.updateMany({
        where: {
          id: refund.id,
          status: 'PENDING',
          OR: [{ lastCheckedAt: null }, { lastCheckedAt: { lte: new Date(now.getTime() - interval) } }],
        },
        data: { lastCheckedAt: now },
      });
      if (gate.count === 0) return;

      const current = await this.prisma.refund.findUniqueOrThrow({ where: { id: refund.id } });
      if (current.status !== 'PENDING') return;

      // First, so a provider that keeps failing cannot hide an old refund from the people who must look at it.
      await this.alertOnce(
        current,
        'refund.stuck',
        now.getTime() - current.createdAt.getTime() >= STUCK_AFTER_MS,
        `refund ${current.id} has been pending for over 24 hours. Check it with the provider`,
      );

      if (current.sentAt === null) {
        // Never sent (we stopped between saving and sending). Leave a request that is still being sent alone.
        if (now.getTime() - current.createdAt.getTime() >= UNSENT_GRACE_MS) await this.send(current.id);
        return;
      }

      const answer = await this.callProvider(current.id, 'check');
      // Only a positive "no such refund" allows another send. No answer, an outage, or a vague one never does.
      if (answer?.notFound === true && now.getTime() - current.sentAt.getTime() >= RESEND_AFTER_MS) {
        await this.resend(current);
      }
    } catch (error) {
      this.logger.warn(`Refund reconcile for ${refund.id} failed: ${describeError(error)}`);
    }
  }

  /** Sends a refund the provider has no record of, with the same refund id, a limited number of times. */
  private async resend(refund: Refund): Promise<void> {
    const claimed = await this.prisma.refund.updateMany({
      where: { id: refund.id, status: 'PENDING', attempts: { lt: MAX_SEND_ATTEMPTS } },
      data: { attempts: { increment: 1 } },
    });
    if (claimed.count === 0) {
      await this.alertOnce(
        refund,
        'refund.send_exhausted',
        true,
        `refund ${refund.id} was sent ${MAX_SEND_ATTEMPTS} times but the provider has no record of it. Check it with the provider`,
      );
      return;
    }
    await this.callProvider(refund.id, 'refund');
  }

  /** One audit row and one error log per (refund, action): something here needs a human. Never failed by us. */
  private async alertOnce(refund: Refund, action: string, due: boolean, message: string): Promise<void> {
    if (!due) return;
    const existing = await this.prisma.auditLog.findFirst({
      where: { targetType: 'refund', targetId: refund.id, action },
      select: { id: true },
    });
    if (existing) return;
    const order = await this.prisma.order.findUnique({
      where: { id: refund.orderId },
      select: { merchantId: true, environment: true },
    });
    const metadata: Prisma.InputJsonObject = {
      merchantId: order?.merchantId ?? null,
      environment: order?.environment ?? null,
      orderId: refund.orderId,
      amountPaise: refund.amountPaise.toString(),
    };
    await this.prisma.auditLog.create({
      data: { actorEmail: 'system:provider', action, targetType: 'refund', targetId: refund.id, metadata },
    });
    this.logger.error(`ACTION NEEDED: ${message}.`);
  }
}
