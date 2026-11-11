import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import type { OutboxStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { Clock } from './delivery-config';

const DAY_MS = 24 * 60 * 60 * 1000;
export const DELIVERED_RETENTION_DAYS = 30;
export const FAILED_RETENTION_DAYS = 90;
export const RETENTION_BATCH_SIZE = 1000;
/** A safety stop: one run never loops more than this many batches (the rest waits for the next day). */
const MAX_BATCHES_PER_STATUS = 500;

/**
 * Once a day (worker process only): delete finished webhook events that are old enough that nobody will look
 * at them again. DELIVERED rows after 30 days, FAILED rows after 90 days (the longer window lets a merchant fix
 * their endpoint and resend). The age is `updatedAt`, which moves whenever a row changes, so a row that was just
 * resent is never old. PENDING rows are never touched. Delivery attempts go with their event (cascade).
 * Rows are removed 1000 at a time so no single statement holds locks for long, and each delete re-checks the
 * status and age, so a row that changed meanwhile is left alone.
 */
@Injectable()
export class WebhookRetentionService {
  private readonly logger = new Logger(WebhookRetentionService.name);
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly clock: Clock,
  ) {}

  @Cron('17 3 * * *', { name: 'webhook-retention' })
  async tick(): Promise<void> {
    // Tests call cleanupOnce() themselves; a timer firing mid-test would delete rows they are checking.
    if (this.config.get('NODE_ENV') === 'test') return;
    if (this.running) return;
    this.running = true;
    try {
      const result = await this.cleanupOnce();
      if (result.delivered + result.failed > 0) {
        this.logger.log(`Deleted ${result.delivered} delivered and ${result.failed} failed webhook event(s).`);
      }
    } catch (error) {
      this.logger.error(`Webhook cleanup failed: ${(error as Error).message}`);
    } finally {
      this.running = false;
    }
  }

  async cleanupOnce(): Promise<{ delivered: number; failed: number }> {
    const now = this.clock.now().getTime();
    const delivered = await this.deleteOlderThan('DELIVERED', new Date(now - DELIVERED_RETENTION_DAYS * DAY_MS));
    const failed = await this.deleteOlderThan('FAILED', new Date(now - FAILED_RETENTION_DAYS * DAY_MS));
    return { delivered, failed };
  }

  private async deleteOlderThan(status: OutboxStatus, cutoff: Date): Promise<number> {
    let total = 0;
    for (let batch = 0; batch < MAX_BATCHES_PER_STATUS; batch += 1) {
      const rows = await this.prisma.webhookOutbox.findMany({
        where: { status, updatedAt: { lt: cutoff } },
        select: { id: true },
        orderBy: { updatedAt: 'asc' },
        take: RETENTION_BATCH_SIZE,
      });
      if (rows.length === 0) break;
      const { count } = await this.prisma.webhookOutbox.deleteMany({
        where: { id: { in: rows.map((row) => row.id) }, status, updatedAt: { lt: cutoff } },
      });
      total += count;
      if (rows.length < RETENTION_BATCH_SIZE) break;
    }
    return total;
  }
}
