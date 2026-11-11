import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Environment, Prisma } from '@prisma/client';
import { WEBHOOK_API_VERSION, WEBHOOK_TEST_EVENT, type WebhookEvent, type WebhookPayload } from '@upi/shared';
import { randomBytes } from 'node:crypto';
import { toOrderResponse } from '../orders/order.mapper';
import type { OrderWithAccount } from '../orders/orders.service';
import { toRefundResponse } from '../refunds/refund.mapper';
import type { RefundWithOrder } from '../refunds/refunds.service';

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
    if ('refundId' in input) {
      const refund = await tx.refund.findUniqueOrThrow({
        where: { id: input.refundId },
        include: { order: { include: { paymentAccount: true } } },
      });
      return this.write(tx, input.type, [{ order: refund.order, refund }]);
    }
    return this.recordOrders(tx, input.type, [input.orderId]);
  }

  /** The same event for many orders at once (batch expiry): a handful of queries however many orders there are. */
  async recordOrders(tx: Prisma.TransactionClient, type: WebhookEvent, orderIds: string[]): Promise<number> {
    if (orderIds.length === 0) return 0;
    const orders = await tx.order.findMany({
      where: { id: { in: orderIds } },
      include: { paymentAccount: true },
      orderBy: { id: 'asc' },
    });
    if (orders.length !== orderIds.length) throw new Error('Webhook event for an order that does not exist.');
    return this.write(
      tx,
      type,
      orders.map((order) => ({ order, refund: null })),
    );
  }

  private async write(
    tx: Prisma.TransactionClient,
    type: WebhookEvent,
    items: { order: OrderWithAccount; refund: RefundWithOrder | null }[],
  ): Promise<number> {
    // Same merchant and same environment only: a sandbox order never reaches a live endpoint, or the reverse.
    const endpointsByScope = new Map<string, { id: string }[]>();
    for (const { order } of items) {
      const scope = `${order.merchantId}:${order.environment}`;
      if (endpointsByScope.has(scope)) continue;
      endpointsByScope.set(
        scope,
        await tx.webhookEndpoint.findMany({
          where: {
            merchantId: order.merchantId,
            environment: order.environment,
            active: true,
            OR: [{ events: { isEmpty: true } }, { events: { has: type } }],
          },
          select: { id: true },
          orderBy: { id: 'asc' },
        }),
      );
    }

    const rows: Prisma.WebhookOutboxCreateManyInput[] = [];
    for (const { order, refund } of items) {
      const endpoints = endpointsByScope.get(`${order.merchantId}:${order.environment}`) ?? [];
      if (endpoints.length === 0) continue;

      const eventId = newEventId();
      const payload: WebhookPayload = {
        id: eventId,
        type,
        api_version: WEBHOOK_API_VERSION,
        created_at: new Date().toISOString(),
        environment: order.environment === 'LIVE' ? 'live' : 'sandbox',
        data: refund
          ? { refund: toRefundResponse(refund), order: toOrderResponse(order, this.publicWebUrl) }
          : { order: toOrderResponse(order, this.publicWebUrl) },
      };
      const body = JSON.stringify(payload);
      for (const endpoint of endpoints) {
        rows.push({ eventId, eventType: type, orderId: order.id, webhookEndpointId: endpoint.id, body });
      }
    }
    if (rows.length === 0) return 0;
    return (await tx.webhookOutbox.createMany({ data: rows })).count;
  }

  /** A `webhook.test` event for ONE endpoint (the merchant pressed "send test event"). No order is involved. */
  async recordTest(
    tx: Prisma.TransactionClient,
    endpoint: { id: string; environment: Environment },
  ): Promise<{ id: string; eventId: string }> {
    const eventId = newEventId();
    const payload: WebhookPayload = {
      id: eventId,
      type: WEBHOOK_TEST_EVENT,
      api_version: WEBHOOK_API_VERSION,
      created_at: new Date().toISOString(),
      environment: endpoint.environment === 'LIVE' ? 'live' : 'sandbox',
      data: { message: 'This is a test event. Your endpoint is set up correctly if you can read this.' },
    };
    const row = await tx.webhookOutbox.create({
      data: {
        eventId,
        eventType: WEBHOOK_TEST_EVENT,
        webhookEndpointId: endpoint.id,
        body: JSON.stringify(payload),
      },
      select: { id: true },
    });
    return { id: row.id, eventId };
  }
}

const newEventId = () => `evt_${randomBytes(16).toString('hex')}`;
