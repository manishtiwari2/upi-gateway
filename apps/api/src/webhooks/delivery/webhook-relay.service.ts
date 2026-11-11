import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { Clock, DeliveryConfig } from './delivery-config';
import { WebhookQueue } from './webhook-queue';

/**
 * Moves due outbox rows onto the queue. A row is due when it is PENDING, its time has come, and nobody holds a
 * lease on it. The relay claims a batch under `FOR UPDATE SKIP LOCKED` (several relays may run at once, each gets
 * different rows), stamps a lease on each row, and queues one job per row (jobId = row id).
 *
 * If Redis loses its jobs the leases simply run out and the next pass queues the rows again. If queuing fails the
 * same thing happens. The database decides what is still owed; the queue never does.
 */
@Injectable()
export class WebhookRelayService {
  private readonly logger = new Logger(WebhookRelayService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: DeliveryConfig,
    private readonly clock: Clock,
    private readonly queue: WebhookQueue,
  ) {}

  /** One pass. Returns how many rows were queued. */
  async relayOnce(): Promise<number> {
    const now = this.clock.now();
    const lease = new Date(now.getTime() + this.config.claimLeaseMs);

    const ids = await this.prisma.$transaction(async (tx) => {
      const due = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM "WebhookOutbox"
        WHERE status = 'PENDING' AND "nextAttemptAt" <= ${now} AND ("lockedUntil" IS NULL OR "lockedUntil" <= ${now})
        ORDER BY "nextAttemptAt" ASC
        LIMIT ${this.config.relayBatchSize}
        FOR UPDATE SKIP LOCKED`;
      if (due.length === 0) return [];
      const claimed = due.map((row) => row.id);
      await tx.webhookOutbox.updateMany({ where: { id: { in: claimed } }, data: { lockedUntil: lease } });
      return claimed;
    });

    let queued = 0;
    for (const outboxId of ids) {
      try {
        await this.queue.add({ outboxId, lease: lease.toISOString() });
        queued += 1;
      } catch (error) {
        // The lease expires and a later pass tries again.
        this.logger.error(`Could not queue webhook ${outboxId}: ${(error as Error).message}`);
      }
    }
    return queued;
  }
}
