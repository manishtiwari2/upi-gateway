import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { EmailTokensService } from '../auth/email-tokens.service';
import { SessionService } from '../auth/session.service';
import { ExpiryService } from '../orders/expiry.service';
import { ProvidersModule } from '../providers/providers.module';
import { RefundReconcileService } from '../refunds/refund-reconcile.service';
import { RefundsService } from '../refunds/refunds.service';
import { DeliveryConfig } from '../webhooks/delivery/delivery-config';
import { WebhookDeliveryModule } from '../webhooks/delivery/webhook-delivery.module';
import { WebhookEventsModule } from '../webhooks/webhook-events.module';
import { JobLock } from './job-lock';
import { JobScheduler } from './job-scheduler';
import { WorkerHeartbeat } from './worker-heartbeat';

/**
 * Scheduled jobs. Imported by WorkerModule only: the API process registers no timers, so scaling the API never
 * multiplies the jobs. The job services are provided here directly (they only need Prisma, providers and the
 * webhook outbox), not through OrdersModule or AuthModule, so the worker loads no controllers or auth logic.
 */
@Module({
  imports: [ScheduleModule.forRoot(), ProvidersModule, WebhookEventsModule, WebhookDeliveryModule],
  providers: [
    ExpiryService,
    RefundsService,
    RefundReconcileService,
    SessionService,
    EmailTokensService,
    DeliveryConfig,
    WorkerHeartbeat,
    JobLock,
    JobScheduler,
  ],
})
export class JobsModule {}
