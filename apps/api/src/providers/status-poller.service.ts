import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { LATE_PAYMENT_WINDOW_MS } from './payment-evidence.service';
import { describeError } from './provider-error';
import { ProviderGatewayService } from './provider-gateway.service';

/** A pending gateway order is asked about at most this often by the background job. */
export const PENDING_POLL_INTERVAL_MS = 30_000;
/** An expired or cancelled order is asked about this often during the first hour after its expiry time... */
export const EXPIRED_POLL_INTERVAL_MS = 5 * 60_000;
export const EXPIRED_RECENT_WINDOW_MS = 60 * 60_000;
/** ...and this often for the rest of the 24-hour late-payment window (abandoned checkouts are the common case). */
export const EXPIRED_OLD_POLL_INTERVAL_MS = 30 * 60_000;
/** Orders handled per run, and how many provider calls run at once. */
export const POLL_BATCH_SIZE = 100;
/** The pre-expiry check stops starting new provider calls after this long, so a slow provider cannot stall expiry. */
export const EXPIRY_CONFIRM_BUDGET_MS = 20_000;
const POLL_CONCURRENCY = 5;
const RUN_EVERY_MS = 15_000;

/**
 * Background status checks for gateway orders, for the customers who paid and
 * closed the page, and for gateways without webhooks (Paytm). Webhooks and the
 * pay page still work as before; this job is the safety net.
 *
 * Every call goes through `ProviderGatewayService.refreshStatus`, whose
 * conditional update on `lastCheckedAt` lets only one caller per order per
 * interval through, so several API instances can run this job at once.
 *
 * Cancelled orders are checked like expired ones: cancelling does not close the
 * provider's hosted session, so a customer can still pay afterwards, and that
 * payment has to be noticed (it raises an alert; see PaymentEvidenceService).
 */
@Injectable()
export class StatusPollerService {
  private readonly logger = new Logger(StatusPollerService.name);
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly gateway: ProviderGatewayService,
    private readonly config: ConfigService,
  ) {}

  @Interval('provider-status-poll', RUN_EVERY_MS)
  async run(): Promise<void> {
    // Tests call pollOnce() themselves; a timer firing mid-test would change what the mocks see.
    if (this.config.get('NODE_ENV') === 'test' || this.running) return;
    this.running = true;
    try {
      const checked = await this.pollOnce();
      if (checked > 0) this.logger.debug(`Checked ${checked} gateway order(s)`);
    } catch (error) {
      this.logger.error(`Status poll failed: ${describeError(error)}`);
    } finally {
      this.running = false;
    }
  }

  /**
   * Asks the provider about gateway orders that could still turn out paid and are due: pending orders, and expired or
   * cancelled orders inside the late-payment window (less often the older they get). Least recently checked first.
   * Returns how many were handled.
   */
  async pollOnce(now: Date = new Date(), limit: number = POLL_BATCH_SIZE): Promise<number> {
    const lateCutoff = new Date(now.getTime() - LATE_PAYMENT_WINDOW_MS);
    const recentCutoff = new Date(now.getTime() - EXPIRED_RECENT_WINDOW_MS);
    const dueBefore = (ms: number) => ({
      OR: [{ lastCheckedAt: null }, { lastCheckedAt: { lte: new Date(now.getTime() - ms) } }],
    });
    const closed = ['EXPIRED', 'CANCELLED'] as const;
    const orders = await this.prisma.order.findMany({
      where: {
        environment: 'LIVE',
        providerCheckout: { not: Prisma.DbNull }, // a checkout was started, so the customer could have paid
        paymentAccount: { is: { provider: { not: 'MANUAL_UPI' } } },
        OR: [
          { status: 'PENDING', ...dueBefore(PENDING_POLL_INTERVAL_MS) },
          { status: { in: [...closed] }, expiresAt: { gte: recentCutoff }, ...dueBefore(EXPIRED_POLL_INTERVAL_MS) },
          {
            status: { in: [...closed] },
            expiresAt: { gte: lateCutoff, lt: recentCutoff },
            ...dueBefore(EXPIRED_OLD_POLL_INTERVAL_MS),
          },
        ],
      },
      orderBy: { lastCheckedAt: { sort: 'asc', nulls: 'first' } },
      take: limit,
      include: { paymentAccount: true },
    });
    // A full batch means more orders may be waiting past their interval: say so, so the lag can be noticed.
    if (orders.length === limit) this.logger.warn(`Status poll batch is full (${limit}); more orders may be waiting`);

    for (let i = 0; i < orders.length; i += POLL_CONCURRENCY) {
      await Promise.all(
        orders.slice(i, i + POLL_CONCURRENCY).map((order) => {
          const interval =
            order.status === 'PENDING'
              ? PENDING_POLL_INTERVAL_MS
              : order.expiresAt >= recentCutoff
                ? EXPIRED_POLL_INTERVAL_MS
                : EXPIRED_OLD_POLL_INTERVAL_MS;
          return this.gateway.refreshStatus(order, interval);
        }),
      );
    }
    return orders.length;
  }

  /**
   * Before the expiry job gives up on gateway orders whose time is up, asks the provider once more: a customer who
   * paid in the last seconds (or whose confirmation is still on its way) must not see the order expire. This is best
   * effort and time boxed: if the provider is slow or down it stops starting new calls after `budgetMs`, and the
   * orders expire anyway; the late-payment window picks a payment up later. Never throws.
   */
  async confirmBeforeExpiry(
    now: Date = new Date(),
    limit: number = POLL_BATCH_SIZE * 2,
    budgetMs: number = EXPIRY_CONFIRM_BUDGET_MS,
  ): Promise<number> {
    const deadline = Date.now() + budgetMs;
    let confirmed = 0;
    try {
      const orders = await this.prisma.order.findMany({
        where: {
          environment: 'LIVE',
          status: 'PENDING',
          expiresAt: { lte: now },
          providerCheckout: { not: Prisma.DbNull },
          paymentAccount: { is: { provider: { not: 'MANUAL_UPI' } } },
        },
        orderBy: { expiresAt: 'asc' },
        take: limit,
        include: { paymentAccount: true },
      });
      for (let i = 0; i < orders.length && Date.now() < deadline; i += POLL_CONCURRENCY) {
        const chunk = orders.slice(i, i + POLL_CONCURRENCY);
        await Promise.all(chunk.map((order) => this.gateway.confirmNow(order)));
        confirmed += chunk.length;
      }
    } catch (error) {
      this.logger.warn(`Pre-expiry check failed: ${describeError(error)}`);
    }
    return confirmed;
  }
}
