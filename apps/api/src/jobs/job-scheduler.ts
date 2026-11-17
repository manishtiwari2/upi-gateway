import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, Interval } from '@nestjs/schedule';
import { EmailTokensService } from '../auth/email-tokens.service';
import { SessionService } from '../auth/session.service';
import { WORKER_HEARTBEAT_EVERY_MS, type JobName } from '../common/heartbeat';
import { describeErrorSafely } from '../common/mask';
import { reportError } from '../observability/sentry';
import { ExpiryService } from '../orders/expiry.service';
import { StatusPollerService } from '../providers/status-poller.service';
import { RefundReconcileService } from '../refunds/refund-reconcile.service';
import { WebhookRetentionService } from '../webhooks/delivery/webhook-retention.service';
import { JobLock } from './job-lock';
import { WorkerHeartbeat } from './worker-heartbeat';

/**
 * Every scheduled job, in one place, in the worker process only (the API serves requests and runs no timers).
 * Each tick takes a Postgres advisory lock first, so with several workers a job runs once per tick, not once per
 * worker. The jobs themselves stay safe to overlap (row locks, conditional updates); the lock just avoids the
 * duplicate work and duplicate provider calls.
 */
@Injectable()
export class JobScheduler {
  private readonly logger = new Logger(JobScheduler.name);

  constructor(
    private readonly locks: JobLock,
    private readonly config: ConfigService,
    private readonly expiry: ExpiryService,
    private readonly poller: StatusPollerService,
    private readonly reconcile: RefundReconcileService,
    private readonly sessions: SessionService,
    private readonly emailTokens: EmailTokensService,
    private readonly retention: WebhookRetentionService,
    private readonly heartbeat: WorkerHeartbeat,
  ) {}

  /** Runs `fn` under the job's lock. Never throws: a failed job is logged and tried again next tick. */
  async runLocked(name: JobName, fn: () => Promise<unknown>): Promise<boolean> {
    // Tests call the jobs themselves; a timer firing mid-test would change what they check.
    if (this.config.get('NODE_ENV') === 'test') return false;
    try {
      const ran = await this.locks.run(name, fn);
      // "Success" means the run finished without throwing; the services log their own inner failures.
      if (ran) await this.heartbeat.recordJobSuccess(name);
      return ran;
    } catch (error) {
      this.logger.error(`Job ${name} failed: ${describeErrorSafely(error)}`);
      reportError(error);
      return false;
    }
  }

  /** Every worker beats (no lock): the readiness check wants to know that at least one is alive. */
  @Interval('worker-heartbeat', WORKER_HEARTBEAT_EVERY_MS)
  workerHeartbeat() {
    if (this.config.get('NODE_ENV') === 'test') return Promise.resolve();
    return this.heartbeat.beat();
  }

  @Interval('order-expiry', 60_000)
  orderExpiry() {
    return this.runLocked('order-expiry', () => this.expiry.run());
  }

  @Interval('provider-status-poll', 15_000)
  providerStatusPoll() {
    return this.runLocked('provider-status-poll', () => this.poller.run());
  }

  @Interval('refund-reconcile', 30_000)
  refundReconcile() {
    return this.runLocked('refund-reconcile', () => this.reconcile.run());
  }

  @Cron('0 3 * * *', { name: 'session-cleanup' })
  sessionCleanup() {
    return this.runLocked('session-cleanup', () => this.sessions.deleteOldSessions());
  }

  @Cron('30 3 * * *', { name: 'email-token-cleanup' })
  emailTokenCleanup() {
    return this.runLocked('email-token-cleanup', () => this.emailTokens.deleteOld());
  }

  @Cron('17 3 * * *', { name: 'webhook-retention' })
  webhookRetention() {
    return this.runLocked('webhook-retention', () => this.retention.tick());
  }
}
