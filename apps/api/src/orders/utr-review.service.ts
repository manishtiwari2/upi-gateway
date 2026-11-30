import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import type { Order, Prisma } from '@prisma/client';
import { MAX_UTR_ATTEMPTS, rupeesToPaise, type ApproveUtrInput } from '@upi/shared';
import type { AuthUser } from '../auth/auth.types';
import { isUniqueViolation } from '../common/prisma-errors';
import { PrismaService } from '../prisma/prisma.service';
import { assertMerchantNotSuspended } from '../merchant/merchant-status';
import { WebhookEventsService } from '../webhooks/webhook-events.service';
import type { OrderScope } from './orders.service';

/** After a rejection the customer gets at least this long to send a corrected UTR. */
const RESUBMIT_WINDOW_MS = 15 * 60_000;

/**
 * Manual UPI flow: the customer submits the UTR from their UPI app, and the
 * merchant checks their bank statement and approves or rejects it.
 */
@Injectable()
export class UtrReviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly webhooks: WebhookEventsService,
  ) {}

  /** Customer side. Called from the public checkout page. */
  async submit(orderId: string, utr: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const order = await this.lock(tx, orderId);
      const account = order.paymentAccountId
        ? await tx.paymentAccount.findUnique({ where: { id: order.paymentAccountId } })
        : null;

      if (order.environment !== 'LIVE' || account?.provider !== 'MANUAL_UPI') {
        throw new UnprocessableEntityException('This order does not accept UTR submissions.');
      }
      if (order.status !== 'PENDING') {
        throw new ConflictException(`This order is ${order.status.toLowerCase()}.`);
      }
      if (order.customerUtr) {
        throw new ConflictException('A UTR is already waiting for review.');
      }
      if (order.expiresAt <= new Date()) {
        throw new ConflictException('This payment link has expired.');
      }
      if (order.utrAttempts >= MAX_UTR_ATTEMPTS) {
        throw new UnprocessableEntityException('No UTR attempts left for this order. Contact the merchant.');
      }

      // A UTR can pay for one order only: not one already paid, and not one
      // another order of this merchant is waiting on.
      const clash = await tx.order.findFirst({
        where: {
          merchantId: order.merchantId,
          id: { not: order.id },
          OR: [{ utr }, { status: 'PENDING', customerUtr: utr }],
        },
        select: { id: true },
      });
      if (clash) throw new ConflictException('This UTR has already been used.');

      await tx.order.update({
        where: { id: order.id },
        data: {
          customerUtr: utr,
          utrSubmittedAt: new Date(),
          utrAttempts: { increment: 1 },
          reviewNote: null,
        },
      });
      await this.webhooks.record(tx, { type: 'order.utr_submitted', orderId: order.id });
    });
  }

  /** Merchant side: the UTR and amount must match what the bank statement shows. */
  async approve(scope: OrderScope, orderNo: string, input: ApproveUtrInput, actor: AuthUser, ip?: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const orderId = await this.findInScope(tx, scope, orderNo);
        await assertMerchantNotSuspended(tx, scope.merchantId);
        const order = await this.lock(tx, orderId);
        this.assertAwaitingReview(order);

        if (input.utr !== order.customerUtr) {
          throw new UnprocessableEntityException('The UTR does not match the one the customer submitted.');
        }
        const received = rupeesToPaise(input.amount_received);
        if (received !== order.amountPaise) {
          throw new UnprocessableEntityException(
            'The amount received does not match the order amount. Reject the UTR if the customer paid a different amount.',
          );
        }

        const updated = await tx.order.update({
          where: { id: order.id, status: 'PENDING', customerUtr: input.utr },
          data: { status: 'PAID', utr: input.utr, verifiedBy: 'MERCHANT_UTR_REVIEW', paidAt: new Date() },
          include: { paymentAccount: true },
        });
        await this.audit(tx, actor, 'order.utr_approve', order.id, { utr: input.utr }, ip);
        await this.webhooks.record(tx, { type: 'order.paid', orderId: order.id });
        return updated;
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException('This UTR is already recorded on another paid order.');
      }
      throw error;
    }
  }

  async reject(scope: OrderScope, orderNo: string, reason: string, actor: AuthUser, ip?: string) {
    return this.prisma.$transaction(async (tx) => {
      const order = await this.lock(tx, await this.findInScope(tx, scope, orderNo));
      this.assertAwaitingReview(order);

      const canRetry = order.utrAttempts < MAX_UTR_ATTEMPTS;
      const minExpiry = new Date(Date.now() + RESUBMIT_WINDOW_MS);
      const updated = await tx.order.update({
        where: { id: order.id },
        data: {
          customerUtr: null,
          reviewNote: reason,
          // Give the customer time to send a corrected UTR.
          expiresAt: canRetry && order.expiresAt < minExpiry ? minExpiry : undefined,
        },
        include: { paymentAccount: true },
      });
      await this.audit(tx, actor, 'order.utr_reject', order.id, { utr: order.customerUtr, reason }, ip);
      await this.webhooks.record(tx, { type: 'order.utr_rejected', orderId: order.id });
      return updated;
    });
  }

  private assertAwaitingReview(order: Order): asserts order is Order & { customerUtr: string } {
    if (order.status !== 'PENDING' || !order.customerUtr) {
      throw new ConflictException('This order has no UTR waiting for review.');
    }
  }

  private async lock(tx: Prisma.TransactionClient, orderId: string): Promise<Order> {
    await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${orderId} FOR UPDATE`;
    const order = await tx.order.findUnique({ where: { id: orderId } });
    if (!order) throw new NotFoundException('Order not found.');
    return order;
  }

  private async findInScope(tx: Prisma.TransactionClient, scope: OrderScope, orderNo: string): Promise<string> {
    const found = await tx.order.findFirst({ where: { ...scope, orderNo }, select: { id: true } });
    if (!found) throw new NotFoundException('Order not found.');
    return found.id;
  }

  private audit(
    tx: Prisma.TransactionClient,
    actor: AuthUser,
    action: string,
    orderId: string,
    metadata: Prisma.InputJsonValue,
    ip?: string,
  ) {
    return tx.auditLog.create({
      data: {
        actorId: actor.userId,
        actorEmail: actor.email,
        action,
        targetType: 'order',
        targetId: orderId,
        metadata,
        ip,
      },
    });
  }
}
