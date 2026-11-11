import { Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { buildWebhookSignatureHeader } from '@upi/shared/dist/webhook-signature';
import { CredentialsCipher } from '../../common/credentials-cipher.service';
import { PrismaService } from '../../prisma/prisma.service';
import { Clock, DeliveryConfig } from './delivery-config';
import { WebhookSender, type SendResult } from './webhook-sender';

/** What the relay puts on the queue. `lease` is the claim the relay made on the row. */
export interface DeliveryJob {
  outboxId: string;
  lease: string;
}

export type DeliveryOutcome = 'skipped' | 'delivered' | 'retry' | 'failed';

/**
 * Sends one queued event and writes down the result.
 *
 * The outbox row is the source of truth; a queue job is only a nudge. Two guards make sure an attempt is recorded
 * once even if the queue hands the same job to two workers (or the queue was wiped and filled again):
 *  - take: a worker may only start if the row still carries exactly the lease named in its job (compare-and-swap),
 *    and swaps it for its own send lease. A second job for the same claim finds the lease gone and does nothing.
 *  - record: the result is written only if the row still carries that send lease and the attempt counter has not
 *    moved; the delivery row is unique per (event, attempt) on top of that.
 * If the process dies mid-send the send lease expires and the relay queues the row again: at-least-once.
 */
@Injectable()
export class WebhookDeliveryService {
  private readonly logger = new Logger(WebhookDeliveryService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly cipher: CredentialsCipher,
    private readonly sender: WebhookSender,
    private readonly config: DeliveryConfig,
    private readonly clock: Clock,
  ) {}

  async deliver(job: DeliveryJob): Promise<DeliveryOutcome> {
    const claimed = new Date(job.lease);
    let sendLease = new Date(this.clock.now().getTime() + this.config.sendLeaseMs);
    if (sendLease.getTime() === claimed.getTime()) sendLease = new Date(sendLease.getTime() + 1);

    const taken = await this.prisma.webhookOutbox.updateMany({
      where: { id: job.outboxId, status: 'PENDING', lockedUntil: claimed },
      data: { lockedUntil: sendLease },
    });
    if (taken.count !== 1) return 'skipped';

    try {
      const row = await this.prisma.webhookOutbox.findUniqueOrThrow({
        where: { id: job.outboxId },
        include: { endpoint: true },
      });

      if (!row.endpoint.active) {
        // Turned off after the event was written: do not call it. The merchant can resend after turning it on.
        await this.prisma.webhookOutbox.updateMany({
          where: { id: row.id, status: 'PENDING', lockedUntil: sendLease },
          data: { status: 'FAILED', lockedUntil: null, lastError: 'endpoint_inactive' },
        });
        return 'failed';
      }

      const now = this.clock.now();
      const secrets = [this.cipher.decrypt<string>(row.endpoint.secretEnc)];
      if (row.endpoint.previousSecretEnc && (row.endpoint.previousSecretExpiresAt ?? 0) > now) {
        secrets.push(this.cipher.decrypt<string>(row.endpoint.previousSecretEnc)); // rotation overlap: two v1=
      }
      const timestamp = Math.floor(now.getTime() / 1000);
      // Same body bytes on every attempt; fresh timestamp and signature each time.
      const result = await this.sender.send({
        url: row.endpoint.url,
        body: row.body,
        headers: {
          'content-type': 'application/json',
          'user-agent': 'UPI-Gateway-Webhooks/1.0',
          'webhook-id': row.eventId,
          'webhook-event': row.eventType,
          'webhook-timestamp': String(timestamp),
          'webhook-signature': buildWebhookSignatureHeader(secrets, timestamp, row.body),
        },
      });
      return await this.record(row, sendLease, result);
    } catch (error) {
      // Nothing was written down: give the row back so it can be tried again without waiting for the lease.
      await this.prisma.webhookOutbox
        .updateMany({
          where: { id: job.outboxId, status: 'PENDING', lockedUntil: sendLease },
          data: { lockedUntil: null },
        })
        .catch(() => undefined);
      throw error;
    }
  }

  private async record(
    row: { id: string; attempts: number },
    sendLease: Date,
    result: SendResult,
  ): Promise<DeliveryOutcome> {
    const attempt = row.attempts + 1;
    const finishedAt = this.clock.now();
    const waitSeconds = this.config.retryScheduleSeconds[attempt - 1];

    let outcome: DeliveryOutcome;
    let data: Prisma.WebhookOutboxUpdateManyMutationInput;
    if (result.success) {
      outcome = 'delivered';
      data = { status: 'DELIVERED', attempts: attempt, deliveredAt: finishedAt, lockedUntil: null, lastError: null };
    } else if (waitSeconds === undefined) {
      outcome = 'failed'; // that was the last attempt
      data = { status: 'FAILED', attempts: attempt, lockedUntil: null, lastError: result.errorLabel };
    } else {
      outcome = 'retry';
      data = {
        attempts: attempt,
        nextAttemptAt: new Date(finishedAt.getTime() + waitSeconds * 1000),
        lockedUntil: null,
        lastError: result.errorLabel,
      };
    }

    const recorded = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.webhookOutbox.updateMany({
        where: { id: row.id, status: 'PENDING', lockedUntil: sendLease, attempts: row.attempts },
        data,
      });
      if (count !== 1) return false; // someone else took the row over (our lease ran out): not our attempt to record
      await tx.webhookDelivery.create({
        data: {
          outboxId: row.id,
          attempt,
          responseCode: result.statusCode,
          responseBody: result.responseBody,
          errorLabel: result.errorLabel,
          durationMs: result.durationMs,
          success: result.success,
        },
      });
      return true;
    });
    if (!recorded) {
      this.logger.warn(`Webhook ${row.id}: attempt ${attempt} was sent but the row had moved on; not recording it.`);
      return 'skipped';
    }
    return outcome;
  }
}
