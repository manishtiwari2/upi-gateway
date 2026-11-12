import { Injectable } from '@nestjs/common';
import { paiseToRupees } from '@upi/shared';
import { PrismaService } from '../prisma/prisma.service';
import { OrdersService, type OrderScope } from './orders.service';

export interface TimelineEvent {
  at: Date;
  kind: 'order' | 'audit' | 'refund' | 'webhook';
  title: string;
  detail: string | null;
}

/** Audit actions that mean something to a merchant, in words. Others are internal and are left out. */
const AUDIT_TITLES: Record<string, string> = {
  'order.utr_approve': 'UTR approved',
  'order.utr_reject': 'UTR rejected',
  'order.late_payment': 'Payment arrived after the order expired',
  'order.duplicate_payment': 'A second payment arrived for this order',
  'order.paid_after_cancel': 'Payment arrived after the order was cancelled',
  'order.payment_rejected': 'A payment did not match this order and was not accepted',
};

const actorLabel = (email: string) =>
  email.startsWith('system:') ? 'Payment provider' : email.startsWith('api-key:') ? 'API key' : email;

/**
 * One merged, time-ordered story of an order for the dashboard: created, UTR, paid, review decisions,
 * refunds and webhook deliveries. Only fields a merchant already sees elsewhere are included.
 */
@Injectable()
export class OrderTimelineService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: OrdersService,
  ) {}

  async timeline(scope: OrderScope, ref: string): Promise<TimelineEvent[]> {
    const order = await this.orders.find(scope, ref);
    const events: TimelineEvent[] = [{ at: order.createdAt, kind: 'order', title: 'Order created', detail: null }];

    if (order.utrSubmittedAt && order.customerUtr) {
      events.push({
        at: order.utrSubmittedAt,
        kind: 'order',
        title: 'Customer submitted a UTR',
        detail: order.customerUtr,
      });
    }
    if (order.paidAt) {
      const how = order.verifiedBy ? order.verifiedBy.toLowerCase().replace(/_/g, ' ') : null;
      events.push({ at: order.paidAt, kind: 'order', title: 'Paid', detail: how ? `Verified by ${how}` : null });
    }
    if (order.status === 'EXPIRED') events.push({ at: order.expiresAt, kind: 'order', title: 'Expired', detail: null });
    if (order.status === 'CANCELLED')
      events.push({ at: order.updatedAt, kind: 'order', title: 'Cancelled', detail: null });

    const [audits, refunds, webhooks] = await Promise.all([
      this.prisma.auditLog.findMany({
        where: { targetType: 'order', targetId: order.id, action: { in: Object.keys(AUDIT_TITLES) } },
      }),
      this.prisma.refund.findMany({ where: { orderId: order.id } }),
      this.prisma.webhookOutbox.findMany({
        where: { orderId: order.id },
        include: { endpoint: { select: { url: true } } },
      }),
    ]);

    for (const audit of audits) {
      const meta = (audit.metadata ?? {}) as { utr?: string; reason?: string };
      const detail = [`By ${actorLabel(audit.actorEmail)}`, meta.utr ? `UTR ${meta.utr}` : null, meta.reason ?? null]
        .filter(Boolean)
        .join(' · ');
      events.push({ at: audit.createdAt, kind: 'audit', title: AUDIT_TITLES[audit.action], detail });
    }
    for (const refund of refunds) {
      events.push({
        at: refund.createdAt,
        kind: 'refund',
        title: `Refund of ₹${paiseToRupees(refund.amountPaise)} ${refund.status.toLowerCase()}`,
        detail: refund.reason,
      });
    }
    for (const hook of webhooks) {
      const host = (() => {
        try {
          return new URL(hook.endpoint.url).host;
        } catch {
          return 'endpoint';
        }
      })();
      events.push({
        at: hook.deliveredAt ?? hook.createdAt,
        kind: 'webhook',
        title: `Webhook ${hook.eventType} ${hook.status.toLowerCase()}`,
        detail: `${host} · ${hook.attempts} attempt${hook.attempts === 1 ? '' : 's'}`,
      });
    }

    return events.sort((a, b) => a.at.getTime() - b.at.getTime());
  }
}
