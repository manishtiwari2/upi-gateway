import { Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import type { Environment, Prisma, WebhookEndpoint } from '@prisma/client';
import {
  MAX_WEBHOOK_ENDPOINTS,
  WEBHOOK_SECRET_OVERLAP_HOURS,
  type CreateWebhookEndpointInput,
  type UpdateWebhookEndpointInput,
} from '@upi/shared';
import type { AuthUser } from '../auth/auth.types';
import { CredentialsCipher } from '../common/credentials-cipher.service';
import { randomToken } from '../common/crypto';
import { PlanService } from '../plans/plan.service';
import { PrismaService } from '../prisma/prisma.service';
import { WebhookEventsService } from './webhook-events.service';
import { toEndpointResponse } from './webhook.mapper';
import { WebhookUrlPolicy } from './webhook-url';

/** `whsec_` + 32 random bytes, base64url. Shown once; stored AES-256-GCM encrypted. */
const newSecret = () => `whsec_${randomToken(32)}`;

@Injectable()
export class WebhookEndpointsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cipher: CredentialsCipher,
    private readonly urlPolicy: WebhookUrlPolicy,
    private readonly events: WebhookEventsService,
    private readonly plans: PlanService,
  ) {}

  async list(merchantId: string, environment?: Environment) {
    const rows = await this.prisma.webhookEndpoint.findMany({
      where: { merchantId, ...(environment ? { environment } : {}) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    return rows.map((row) => toEndpointResponse(row));
  }

  async get(merchantId: string, id: string) {
    return toEndpointResponse(await this.find(this.prisma, merchantId, id));
  }

  /** Returns the endpoint plus its signing secret. This is the only time the secret is shown. */
  async create(actor: AuthUser, input: CreateWebhookEndpointInput, ip?: string) {
    const url = this.urlPolicy.assertValid(input.url);
    const environment: Environment = input.environment === 'live' ? 'LIVE' : 'SANDBOX';
    const secret = newSecret();

    const endpoint = await this.prisma.$transaction(async (tx) => {
      // One merchant adds endpoints one at a time, so the limit cannot be beaten by parallel requests.
      await tx.$queryRaw`SELECT id FROM "Merchant" WHERE id = ${actor.merchantId} FOR UPDATE`;
      const existing = await tx.webhookEndpoint.count({ where: { merchantId: actor.merchantId, environment } });
      if (existing >= MAX_WEBHOOK_ENDPOINTS) {
        throw new UnprocessableEntityException(
          `You can have at most ${MAX_WEBHOOK_ENDPOINTS} ${input.environment} webhook endpoints. Delete one first.`,
        );
      }
      await this.plans.assertCanAddWebhookEndpoint(tx, actor.merchantId);
      const created = await tx.webhookEndpoint.create({
        data: {
          merchantId: actor.merchantId,
          environment,
          url: input.url,
          events: input.events,
          description: input.description,
          secretEnc: this.cipher.encrypt(secret),
        },
      });
      await this.audit(
        tx,
        actor,
        'webhook_endpoint.create',
        created.id,
        {
          merchantId: actor.merchantId,
          environment,
          host: url.host,
          events: input.events,
        },
        ip,
      );
      return created;
    });
    return { ...toEndpointResponse(endpoint), secret };
  }

  async update(actor: AuthUser, id: string, input: UpdateWebhookEndpointInput, ip?: string) {
    const url = input.url === undefined ? null : this.urlPolicy.assertValid(input.url);
    return this.prisma.$transaction(async (tx) => {
      await this.find(tx, actor.merchantId, id);
      const updated = await tx.webhookEndpoint.update({
        where: { id },
        data: {
          url: input.url,
          events: input.events,
          description: input.description,
          active: input.active,
        },
      });
      await this.audit(
        tx,
        actor,
        'webhook_endpoint.update',
        id,
        {
          merchantId: actor.merchantId,
          changed: Object.entries(input)
            .filter(([, value]) => value !== undefined)
            .map(([field]) => field),
          ...(url ? { host: url.host } : {}),
        },
        ip,
      );
      return toEndpointResponse(updated);
    });
  }

  async remove(actor: AuthUser, id: string, ip?: string) {
    await this.prisma.$transaction(async (tx) => {
      const endpoint = await this.find(tx, actor.merchantId, id);
      await this.audit(
        tx,
        actor,
        'webhook_endpoint.delete',
        id,
        {
          merchantId: actor.merchantId,
          environment: endpoint.environment,
          host: new URL(endpoint.url).host,
        },
        ip,
      );
      // Its events and delivery attempts go with it (cascade).
      await tx.webhookEndpoint.delete({ where: { id } });
    });
  }

  /**
   * Replaces the signing secret and returns the new one once. The old secret keeps signing for 24 hours (a second
   * `v1=` value), so the merchant can deploy the new one without dropping events.
   */
  async rotate(actor: AuthUser, id: string, ip?: string) {
    const secret = newSecret();
    const rotated = await this.prisma.$transaction(async (tx) => {
      // Parallel rotations run one after another, so the kept previous secret is always the one just replaced.
      await tx.$queryRaw`SELECT id FROM "WebhookEndpoint" WHERE id = ${id} AND "merchantId" = ${actor.merchantId} FOR UPDATE`;
      const current = await this.find(tx, actor.merchantId, id);
      const updated = await tx.webhookEndpoint.update({
        where: { id },
        data: {
          secretEnc: this.cipher.encrypt(secret),
          previousSecretEnc: current.secretEnc,
          previousSecretExpiresAt: new Date(Date.now() + WEBHOOK_SECRET_OVERLAP_HOURS * 3_600_000),
        },
      });
      await this.audit(tx, actor, 'webhook_endpoint.rotate_secret', id, { merchantId: actor.merchantId }, ip);
      return updated;
    });
    return { ...toEndpointResponse(rotated), secret };
  }

  /** Queues a `webhook.test` event for this endpoint only. */
  async sendTest(merchantId: string, id: string) {
    return this.prisma.$transaction(async (tx) => {
      const endpoint = await this.find(tx, merchantId, id);
      if (!endpoint.active) {
        throw new UnprocessableEntityException('Turn this endpoint on before sending a test event.');
      }
      const event = await this.events.recordTest(tx, endpoint);
      return { id: event.id, event_id: event.eventId, status: 'pending' };
    });
  }

  /** Other merchants' endpoints are "not found", never "forbidden". */
  private async find(
    db: Prisma.TransactionClient | PrismaService,
    merchantId: string,
    id: string,
  ): Promise<WebhookEndpoint> {
    const endpoint = await db.webhookEndpoint.findFirst({ where: { id, merchantId } });
    if (!endpoint) throw new NotFoundException('Webhook endpoint not found.');
    return endpoint;
  }

  private audit(
    tx: Prisma.TransactionClient,
    actor: AuthUser,
    action: string,
    endpointId: string,
    metadata: Prisma.InputJsonObject,
    ip?: string,
  ) {
    return tx.auditLog.create({
      data: {
        actorId: actor.userId,
        actorEmail: actor.email,
        action,
        targetType: 'webhook_endpoint',
        targetId: endpointId,
        metadata,
        ip,
      },
    });
  }
}
