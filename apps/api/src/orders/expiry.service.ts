import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service';
import { StatusPollerService } from '../providers/status-poller.service';
import { WebhookEventsService } from '../webhooks/webhook-events.service';

const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
const EXPIRY_BATCH_SIZE = 500;

/**
 * Every minute: expire pending orders whose time is up (500 at a time, each with its webhook event in the same
 * transaction), and drop idempotency keys older than 24h. Rows are locked with SKIP LOCKED and updates are
 * conditional, so running this on several instances at once is safe.
 */
@Injectable()
export class ExpiryService {
  private readonly logger = new Logger(ExpiryService.name);
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly poller: StatusPollerService,
    private readonly config: ConfigService,
    private readonly webhooks: WebhookEventsService,
  ) {}

  @Interval('order-expiry', 60_000)
  async tick(): Promise<void> {
    // Tests call run() themselves; a timer firing mid-test would change what the mocks see.
    if (this.config.get('NODE_ENV') === 'test') return;
    await this.run();
  }

  async run(): Promise<void> {
    if (this.running) return; // a slow run must not pile up behind itself
    this.running = true;
    try {
      // Gateway orders first get one last look at the provider (time boxed, never throws), so a payment made just
      // now is not lost to expiry. A slow or failing provider only shortens that look: expiry itself always runs.
      await this.poller.confirmBeforeExpiry();
      const result = await this.expireDue();
      if (result.expired > 0) this.logger.log(`Expired ${result.expired} order(s)`);
    } catch (error) {
      this.logger.error('Expiry run failed', error as Error);
    } finally {
      this.running = false;
    }
  }

  async expireDue(now: Date = new Date()) {
    let expired = 0;
    for (;;) {
      const batch = await this.expireBatch(now);
      expired += batch;
      if (batch < EXPIRY_BATCH_SIZE) break;
    }
    const purged = await this.prisma.idempotencyKey.deleteMany({
      where: { createdAt: { lt: new Date(now.getTime() - IDEMPOTENCY_TTL_MS) } },
    });
    return { expired, purgedIdempotencyKeys: purged.count };
  }

  /**
   * One bounded batch in ONE transaction: lock the due rows (skipping any another worker holds), expire them and
   * write one `order.expired` outbox row per order, so no expiry exists without its event.
   */
  private async expireBatch(now: Date): Promise<number> {
    return this.prisma.$transaction(
      async (tx) => {
        // UTRs awaiting review never expire on time alone.
        const due = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM "Order"
        WHERE status = 'PENDING' AND "customerUtr" IS NULL AND "expiresAt" <= ${now}
        ORDER BY "expiresAt" ASC
        LIMIT ${EXPIRY_BATCH_SIZE}
        FOR UPDATE SKIP LOCKED`;
        if (due.length === 0) return 0;

        const ids = due.map((row) => row.id);
        const { count } = await tx.order.updateMany({
          where: { id: { in: ids }, status: 'PENDING', customerUtr: null, expiresAt: { lte: now } },
          data: { status: 'EXPIRED' },
        });
        // The rows are locked and were just checked, so every one must have changed. If not, roll back rather than
        // write events for orders that did not expire.
        if (count !== ids.length) throw new Error(`Expiry batch changed ${count} of ${ids.length} locked orders.`);
        await this.webhooks.recordOrders(tx, 'order.expired', ids);
        return count;
      },
      // A full batch is a few queries, but give it room on a busy database (Prisma's default is 5 s).
      { timeout: 60_000, maxWait: 10_000 },
    );
  }
}
