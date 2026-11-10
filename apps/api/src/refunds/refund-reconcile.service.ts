import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';
import { describeError } from '../providers/provider-error';
import { PrismaService } from '../prisma/prisma.service';
import {
  REFUND_CHECK_INTERVAL_MS,
  REFUND_CHECK_OLD_INTERVAL_MS,
  REFUND_RECENT_MS,
  RefundsService,
} from './refunds.service';

const RUN_EVERY_MS = 30_000;
const BATCH_SIZE = 50;
const CONCURRENCY = 5;

/**
 * Background follow-up for open refunds: sends the ones that never went out, learns the final result of the rest,
 * and sends again only what the provider has no record of. See `RefundsService.reconcile` for the rules; every step
 * is guarded by conditional updates, so several API instances can run this at once.
 */
@Injectable()
export class RefundReconcileService {
  private readonly logger = new Logger(RefundReconcileService.name);
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly refunds: RefundsService,
    private readonly config: ConfigService,
  ) {}

  @Interval('refund-reconcile', RUN_EVERY_MS)
  async run(): Promise<void> {
    // Tests call reconcileOnce() themselves; a timer firing mid-test would change what the mocks see.
    if (this.config.get('NODE_ENV') === 'test' || this.running) return;
    this.running = true;
    try {
      await this.reconcileOnce();
    } catch (error) {
      this.logger.error(`Refund reconcile failed: ${describeError(error)}`);
    } finally {
      this.running = false;
    }
  }

  /** Looks at open refunds that are due, least recently checked first. Returns how many were handled. */
  async reconcileOnce(now: Date = new Date(), limit: number = BATCH_SIZE): Promise<number> {
    // The same age-based intervals as the per-refund gate, so refunds that are not due yet cannot fill the batch
    // ahead of ones that are.
    const dueBefore = (ms: number) => ({
      OR: [{ lastCheckedAt: null }, { lastCheckedAt: { lte: new Date(now.getTime() - ms) } }],
    });
    const recentFrom = new Date(now.getTime() - REFUND_RECENT_MS);
    const open = await this.prisma.refund.findMany({
      where: {
        status: 'PENDING',
        OR: [
          { createdAt: { gte: recentFrom }, ...dueBefore(REFUND_CHECK_INTERVAL_MS) },
          { createdAt: { lt: recentFrom }, ...dueBefore(REFUND_CHECK_OLD_INTERVAL_MS) },
        ],
      },
      orderBy: { lastCheckedAt: { sort: 'asc', nulls: 'first' } },
      take: limit,
    });
    for (let i = 0; i < open.length; i += CONCURRENCY) {
      await Promise.all(open.slice(i, i + CONCURRENCY).map((refund) => this.refunds.reconcile(refund, now)));
    }
    return open.length;
  }
}
