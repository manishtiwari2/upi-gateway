import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service';
import { StatusPollerService } from '../providers/status-poller.service';

const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Every minute: expire pending orders whose time is up, and drop idempotency
 * keys older than 24h. Both updates are conditional, so running this on
 * several instances at once is safe. (Webhooks for expiry come in Phase 4.)
 */
@Injectable()
export class ExpiryService {
  private readonly logger = new Logger(ExpiryService.name);
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly poller: StatusPollerService,
    private readonly config: ConfigService,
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
    const expired = await this.prisma.order.updateMany({
      where: { status: 'PENDING', customerUtr: null, expiresAt: { lte: now } }, // UTRs awaiting review never expire
      data: { status: 'EXPIRED' },
    });
    const purged = await this.prisma.idempotencyKey.deleteMany({
      where: { createdAt: { lt: new Date(now.getTime() - IDEMPOTENCY_TTL_MS) } },
    });
    return { expired: expired.count, purgedIdempotencyKeys: purged.count };
  }
}
