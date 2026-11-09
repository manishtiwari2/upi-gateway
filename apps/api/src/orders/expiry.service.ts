import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service';

const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Every minute: expire pending orders whose time is up, and drop idempotency
 * keys older than 24h. Both updates are conditional, so running this on
 * several instances at once is safe. (Webhooks for expiry come in Phase 4.)
 */
@Injectable()
export class ExpiryService {
  private readonly logger = new Logger(ExpiryService.name);

  constructor(private readonly prisma: PrismaService) {}

  @Interval('order-expiry', 60_000)
  async run(): Promise<void> {
    try {
      const result = await this.expireDue();
      if (result.expired > 0) this.logger.log(`Expired ${result.expired} order(s)`);
    } catch (error) {
      this.logger.error('Expiry run failed', error as Error);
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
