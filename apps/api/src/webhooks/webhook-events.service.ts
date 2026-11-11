import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma } from '@prisma/client';
import { WEBHOOK_API_VERSION, type WebhookEvent, type WebhookPayload } from '@upi/shared';
import { randomBytes } from 'node:crypto';
import { toOrderResponse } from '../orders/order.mapper';
import { toRefundResponse } from '../refunds/refund.mapper';

/** What changed. Order events name the order; refund events name the refund (its order is looked up). */
export type RecordEventInput = { type: WebhookEvent } & ({ orderId: string } | { refundId: string });

/**
 * The transactional outbox writer. Call `record` from INSIDE the same `prisma.$transaction` that changes the
 * order or refund, AFTER the change is made: the row it writes is committed or rolled back together with it, so
 * there is never an event without a state change, or a state change without an event.
 *
 * It reads the order/refund back through `tx`, so the payload is exactly the state this transaction leaves behind
 * (it sees its own uncommitted write). The JSON string stored in `body` is the exact text that is signed and sent.
 */
@Injectable()
export class WebhookEventsService {
  private readonly publicWebUrl: string;

  constructor(config: ConfigService) {
    this.publicWebUrl = config.get<string>('PUBLIC_WEB_URL') ?? 'http://localhost:3000';
  }

  /** Returns how many outbox rows were written (one per matching active endpoint; 0 when nobody listens). */
  async record(tx: Prisma.TransactionClient, input: RecordEventInput): Promise<number> {
    const refund =
      'refundId' in input
        ? await tx.refund.findUniqueOrThrow({
            where: { id: input.refundId },
            include: { order: { include: { paymentAccount: true } } },
          })
        : null;
    const order =
      refund?.order ??
      (await tx.order.findUniqueOrThrow({
        where: { id: (input as { orderId: string }).orderId },
        include: { paymentAccount: true },
      }));

    // Same merchant and same environment only: a sandbox order never reaches a live endpoint, or the reverse.
    const endpoints = await tx.webhookEndpoint.findMany({
      where: {
        merchantId: order.merchantId,
        environment: order.environment,
        active: true,
        OR: [{ events: { isEmpty: true } }, { events: { has: input.type } }],
      },
      select: { id: true },
      orderBy: { id: 'asc' },
    });
    if (endpoints.length === 0) return 0;

    const eventId = `evt_${randomBytes(16).toString('hex')}`;
    const payload: WebhookPayload = {
      id: eventId,
      type: input.type,
      api_version: WEBHOOK_API_VERSION,
      created_at: new Date().toISOString(),
      environment: order.environment === 'LIVE' ? 'live' : 'sandbox',
      data: refund
        ? { refund: toRefundResponse(refund), order: toOrderResponse(order, this.publicWebUrl) }
        : { order: toOrderResponse(order, this.publicWebUrl) },
    };
    const body = JSON.stringify(payload);

    const { count } = await tx.webhookOutbox.createMany({
      data: endpoints.map((endpoint) => ({
        eventId,
        eventType: input.type,
        orderId: order.id,
        webhookEndpointId: endpoint.id,
        body,
      })),
    });
    return count;
  }
}
