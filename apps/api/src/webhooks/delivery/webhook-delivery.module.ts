import { Module } from '@nestjs/common';
import { Clock, DeliveryConfig } from './delivery-config';
import { WebhookDeliveryService } from './webhook-delivery.service';
import { WebhookQueue } from './webhook-queue';
import { WebhookRelayService } from './webhook-relay.service';
import { WebhookRetentionService } from './webhook-retention.service';
import { WebhookResolver, WebhookSender } from './webhook-sender';
import { WebhookWorkerRuntime } from './webhook-worker.runtime';

/** Everything that delivers webhooks. Imported by the worker process only, never by the API. */
@Module({
  providers: [
    Clock,
    DeliveryConfig,
    WebhookResolver,
    WebhookSender,
    WebhookQueue,
    WebhookDeliveryService,
    WebhookRelayService,
    WebhookRetentionService,
    WebhookWorkerRuntime,
  ],
  exports: [
    WebhookWorkerRuntime,
    WebhookRelayService,
    WebhookRetentionService,
    WebhookDeliveryService,
    WebhookSender,
    WebhookQueue,
  ],
})
export class WebhookDeliveryModule {}
