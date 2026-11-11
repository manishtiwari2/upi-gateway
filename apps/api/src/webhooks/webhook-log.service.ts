import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { ListWebhookEventsQuery } from '@upi/shared';
import type { AuthUser } from '../auth/auth.types';
import { PrismaService } from '../prisma/prisma.service';
import { toEventDetailResponse, toEventResponse } from './webhook.mapper';

const include = { order: { select: { orderNo: true } }, endpoint: { select: { environment: true } } } as const;

/** Delivery history of a merchant's events, and manual resend. Every query is limited to the merchant's endpoints. */
@Injectable()
export class WebhookLogService {
  constructor(private readonly prisma: PrismaService) {}

  async list(merchantId: string, query: ListWebhookEventsQuery) {
    const where: Prisma.WebhookOutboxWhereInput = {
      endpoint: {
        merchantId,
        ...(query.environment ? { environment: query.environment === 'live' ? 'LIVE' : 'SANDBOX' } : {}),
      },
      ...(query.endpoint ? { webhookEndpointId: query.endpoint } : {}),
      ...(query.type ? { eventType: query.type } : {}),
      ...(query.status ? { status: query.status.toUpperCase() as 'PENDING' | 'DELIVERED' | 'FAILED' } : {}),
      ...(query.order ? { order: { orderNo: query.order } } : {}),
    };

    if (query.cursor) {
      const known = await this.prisma.webhookOutbox.findFirst({
        where: { id: query.cursor, endpoint: { merchantId } },
        select: { id: true },
      });
      if (!known) throw new BadRequestException('Invalid cursor.');
    }

    const rows = await this.prisma.webhookOutbox.findMany({
      where,
      include,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
    });
    const hasMore = rows.length > query.limit;
    const page = hasMore ? rows.slice(0, query.limit) : rows;
    return { data: page.map(toEventResponse), next_cursor: hasMore ? page[page.length - 1].id : null };
  }

  async get(merchantId: string, id: string) {
    const row = await this.prisma.webhookOutbox.findFirst({
      where: { id, endpoint: { merchantId } },
      include: { ...include, deliveries: { orderBy: { attempt: 'asc' } } },
    });
    if (!row) throw new NotFoundException('Webhook event not found.');
    return toEventDetailResponse(row);
  }

  /**
   * Queues one more attempt of a FAILED or DELIVERED event (same body, same event id). Attempt numbers continue.
   * The retry schedule is not restarted: it continues from the attempts already made. An event that used all its
   * attempts gets exactly one more try and is FAILED again if it fails, so the merchant decides about the next resend.
   */
  async resend(actor: AuthUser, id: string, ip?: string) {
    await this.prisma.$transaction(async (tx) => {
      const owned = await tx.webhookOutbox.findFirst({
        where: { id, endpoint: { merchantId: actor.merchantId } },
        select: { id: true },
      });
      if (!owned) throw new NotFoundException('Webhook event not found.');

      await tx.$queryRaw`SELECT id FROM "WebhookOutbox" WHERE id = ${id} FOR UPDATE`;
      const row = await tx.webhookOutbox.findUniqueOrThrow({ where: { id }, include: { endpoint: true } });
      if (row.status === 'PENDING') throw new ConflictException('This event is still waiting to be delivered.');
      if (!row.endpoint.active) throw new UnprocessableEntityException('Turn the endpoint on before resending.');

      await tx.webhookOutbox.update({
        where: { id },
        data: { status: 'PENDING', nextAttemptAt: new Date(), lockedUntil: null },
      });
      await tx.auditLog.create({
        data: {
          actorId: actor.userId,
          actorEmail: actor.email,
          action: 'webhook_event.resend',
          targetType: 'webhook_event',
          targetId: id,
          metadata: {
            merchantId: actor.merchantId,
            endpointId: row.webhookEndpointId,
            eventId: row.eventId,
            previousStatus: row.status,
            attempts: row.attempts,
          },
          ip,
        },
      });
    });
    return this.get(actor.merchantId, id);
  }
}
