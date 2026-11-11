import { Module } from '@nestjs/common';
import { WebhookEndpointsController } from './webhook-endpoints.controller';
import { WebhookEndpointsService } from './webhook-endpoints.service';
import { WebhookEventsController } from './webhook-events.controller';
import { WebhookEventsModule } from './webhook-events.module';
import { WebhookLogService } from './webhook-log.service';
import { WebhookUrlPolicy } from './webhook-url';

/** The merchant dashboard API for webhooks. Delivery itself runs in the worker process (WebhookDeliveryModule). */
@Module({
  imports: [WebhookEventsModule],
  controllers: [WebhookEndpointsController, WebhookEventsController],
  providers: [WebhookEndpointsService, WebhookLogService, WebhookUrlPolicy],
})
export class WebhooksModule {}
