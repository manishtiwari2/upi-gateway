import { Module } from '@nestjs/common';
import { WebhookEventsService } from './webhook-events.service';

/** Just the outbox writer, so orders/providers/refunds can record events without importing the whole feature. */
@Module({
  providers: [WebhookEventsService],
  exports: [WebhookEventsService],
})
export class WebhookEventsModule {}
