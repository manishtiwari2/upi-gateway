import { Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { isUniqueViolation } from '../common/prisma-errors';
import { PrismaService } from '../prisma/prisma.service';
import { WebhookEventsService } from '../webhooks/webhook-events.service';
import type { ProviderEvidence } from './payment-provider';
import { describeError } from './provider-error';
import { sanitizeProviderPayload } from './sanitize';

/** Provider and server clocks may differ by this much. */
export const CLOCK_SKEW_MS = 5 * 60_000;
/** An expired gateway order can still be paid by a late provider confirmation for this long. */
export const LATE_PAYMENT_WINDOW_MS = 24 * 60 * 60_000;

export type EvidenceOutcome =
  | { outcome: 'paid' | 'late_paid' | 'already_paid' | 'not_paid' | 'paid_after_cancel' }
  | { outcome: 'rejected'; reason: string };

const rejected = (reason: string): EvidenceOutcome => ({ outcome: 'rejected', reason });

/**
 * The ONLY place an order becomes PAID from a payment provider. Callers pass
 * evidence that is already authentic (verified signature or status API call);
 * this service checks it matches the order and applies it exactly once.
 */
@Injectable()
export class PaymentEvidenceService {
  private readonly logger = new Logger(PaymentEvidenceService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly webhooks: WebhookEventsService,
  ) {}

  /**
   * @param accountId the payment account whose credentials produced the evidence.
   *   The order must belong to that account, so one merchant's callback can never pay another's order.
   */
  async apply(accountId: string, evidence: ProviderEvidence, now: Date = new Date()): Promise<EvidenceOutcome> {
    try {
      return await this.applyOnce(accountId, evidence, now, false);
    } catch (error) {
      // Another order of this merchant took the same UTR between our check and our update: keep the payment, drop the UTR.
      if (isUniqueViolation(error)) return this.applyOnce(accountId, evidence, now, true);
      throw error;
    }
  }

  private async applyOnce(
    accountId: string,
    evidence: ProviderEvidence,
    now: Date,
    dropUtr: boolean,
  ): Promise<EvidenceOutcome> {
    if (evidence.status !== 'paid') return { outcome: 'not_paid' };

    const order = await this.prisma.order.findFirst({
      where: { orderNo: evidence.orderNo, paymentAccountId: accountId, environment: 'LIVE' },
    });
    if (!order) return this.reject(evidence, 'order_not_found');

    const problem = this.check(order, evidence, now);
    if (problem) {
      await this.flagRejected(order, evidence, problem);
      return this.reject(evidence, problem);
    }

    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${order.id} FOR UPDATE`;
      const current = await tx.order.findUniqueOrThrow({ where: { id: order.id } });
      const meta = { providerTxnId: evidence.providerTxnId, amountPaise: evidence.amountPaise.toString() };

      if (current.status === 'PAID') {
        // Paid orders never change again. A different transaction means the customer paid twice.
        if (current.providerTxnId !== evidence.providerTxnId) {
          const first = await this.auditOnce(tx, 'order.duplicate_payment', current.id, evidence.providerTxnId, meta);
          if (first) this.alert('customer paid twice', current.orderNo, evidence.providerTxnId);
        }
        return { outcome: 'already_paid' } as const;
      }
      if (current.status === 'CANCELLED') {
        const first = await this.auditOnce(tx, 'order.paid_after_cancel', current.id, evidence.providerTxnId, meta);
        if (first) this.alert('payment arrived for a cancelled order', current.orderNo, evidence.providerTxnId);
        return { outcome: 'paid_after_cancel' } as const;
      }

      const late = current.status === 'EXPIRED';
      if (late && now.getTime() > current.expiresAt.getTime() + LATE_PAYMENT_WINDOW_MS) {
        const first = await this.auditOnce(
          tx,
          'order.paid_after_expiry_window',
          current.id,
          evidence.providerTxnId,
          meta,
        );
        if (first) this.alert('payment arrived after the late-payment window', current.orderNo, evidence.providerTxnId);
        return rejected('late_window_closed');
      }

      // A UTR belongs to one order. If it is already on another order, keep the payment but leave the UTR off.
      const utrClash =
        evidence.utr && !dropUtr
          ? await tx.order.findFirst({
              where: { merchantId: current.merchantId, id: { not: current.id }, utr: evidence.utr },
              select: { id: true },
            })
          : null;

      const { count } = await tx.order.updateMany({
        where: { id: current.id, status: { in: ['PENDING', 'EXPIRED'] } },
        data: {
          status: 'PAID',
          verifiedBy: 'PROVIDER',
          providerTxnId: evidence.providerTxnId,
          utr: evidence.utr && !dropUtr && !utrClash ? evidence.utr : undefined,
          paidAt: evidence.occurredAt && evidence.occurredAt < now ? evidence.occurredAt : now,
          providerResponse: sanitizeProviderPayload(evidence.raw),
        },
      });
      if (count === 0) return { outcome: 'already_paid' } as const;

      if (late) await this.auditOnce(tx, 'order.late_payment', current.id, evidence.providerTxnId, meta);
      // Same transaction as the status change: a late payment (EXPIRED -> PAID) is also `order.paid`.
      await this.webhooks.record(tx, { type: 'order.paid', orderId: current.id });
      return { outcome: late ? 'late_paid' : 'paid' } as const;
    });
  }

  /** Returns the reason the evidence cannot be used, or null if it matches the order. */
  private check(order: { amountPaise: bigint; createdAt: Date }, evidence: ProviderEvidence, now: Date): string | null {
    if (!evidence.providerTxnId) return 'missing_transaction_id';
    if (evidence.currency !== 'INR') return 'currency_mismatch';
    if (evidence.amountPaise !== order.amountPaise) return 'amount_mismatch';
    if (!evidence.occurredAt || Number.isNaN(evidence.occurredAt.getTime())) return 'missing_timestamp';
    if (evidence.occurredAt.getTime() > now.getTime() + CLOCK_SKEW_MS) return 'timestamp_in_future';
    if (evidence.occurredAt.getTime() < order.createdAt.getTime() - CLOCK_SKEW_MS) return 'timestamp_before_order';
    return null;
  }

  private reject(evidence: ProviderEvidence, reason: string): EvidenceOutcome {
    // Reasons only: no payload, so nothing sensitive reaches the logs.
    this.logger.warn(`Provider evidence rejected for ${evidence.orderNo}: ${reason}`);
    return rejected(reason);
  }

  /**
   * Money is involved and the order cannot simply be marked paid: the customer was charged and the merchant needs to
   * act (refund, or fulfil by hand). Logged once per case (see `auditOnce`) at error level so log alerting sees it.
   * Order number and provider transaction id only: nothing else from the provider.
   */
  private alert(what: string, orderNo: string, providerTxnId: string): void {
    // The transaction id comes from verified provider data; still keep the log line to plain printable text.
    const txn = providerTxnId.replace(/[^\x20-\x7e]/g, '?').slice(0, 100);
    this.logger.error(`ACTION NEEDED: ${what}. Order ${orderNo}, provider transaction ${txn}.`);
  }

  /**
   * The provider says "paid" but the evidence does not match the order (amount, currency, time). The customer may
   * have been charged while the order stays unpaid, so a human has to look: one audit row and one alert per
   * provider transaction, however often the poller or a webhook sees it again. Never throws.
   */
  private async flagRejected(
    order: { id: string; orderNo: string; amountPaise: bigint },
    evidence: ProviderEvidence,
    reason: string,
  ): Promise<void> {
    if (!evidence.providerTxnId) return; // nothing to key the audit row on; the warning in reject() is all there is
    try {
      const first = await this.prisma.$transaction((tx) =>
        this.auditOnce(tx, 'order.payment_rejected', order.id, evidence.providerTxnId, {
          providerTxnId: evidence.providerTxnId,
          reason,
          providerAmountPaise: evidence.amountPaise.toString(),
          orderAmountPaise: order.amountPaise.toString(),
        }),
      );
      if (first)
        this.alert(
          `provider reports a payment that does not match the order (${reason})`,
          order.orderNo,
          evidence.providerTxnId,
        );
    } catch (error) {
      this.logger.warn(`Could not record a rejected payment for ${order.orderNo}: ${describeError(error)}`);
    }
  }

  /**
   * Writes one audit row per (action, order, provider transaction), so replays do not pile up.
   * Returns true only when this call wrote the row (the first time this case was seen).
   */
  private async auditOnce(
    tx: Prisma.TransactionClient,
    action: string,
    orderId: string,
    providerTxnId: string,
    metadata: Prisma.InputJsonObject,
  ): Promise<boolean> {
    const existing = await tx.auditLog.findFirst({
      where: {
        targetType: 'order',
        targetId: orderId,
        action,
        metadata: { path: ['providerTxnId'], equals: providerTxnId },
      },
      select: { id: true },
    });
    if (existing) return false;
    await tx.auditLog.create({
      data: { actorEmail: 'system:provider', action, targetType: 'order', targetId: orderId, metadata },
    });
    return true;
  }
}
