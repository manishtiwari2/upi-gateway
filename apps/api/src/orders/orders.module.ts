import { Module } from '@nestjs/common';
import { ProvidersModule } from '../providers/providers.module';
import { RateLimitModule } from '../rate-limit/rate-limit.module';
import { RefundReconcileService } from '../refunds/refund-reconcile.service';
import { MerchantRefundsController } from '../refunds/merchant-refunds.controller';
import { RefundsController } from '../refunds/refunds.controller';
import { RefundsService } from '../refunds/refunds.service';
import { WebhookEventsModule } from '../webhooks/webhook-events.module';
import { ApiKeyGuard } from './api-key.guard';
import { CheckoutController } from './checkout.controller';
import { CheckoutService } from './checkout.service';
import { ExpiryService } from './expiry.service';
import { IdempotencyService } from './idempotency.service';
import { MerchantOrdersController } from './merchant-orders.controller';
import { MerchantStatsController } from './merchant-stats.controller';
import { OrderTimelineService } from './order-timeline.service';
import { OrdersController } from './orders.controller';
import { OrdersService } from './orders.service';
import { UtrReviewService } from './utr-review.service';

@Module({
  imports: [ProvidersModule, WebhookEventsModule, RateLimitModule],
  controllers: [
    OrdersController,
    MerchantOrdersController,
    MerchantStatsController,
    CheckoutController,
    RefundsController,
    MerchantRefundsController,
  ],
  providers: [
    OrdersService,
    IdempotencyService,
    ExpiryService,
    ApiKeyGuard,
    UtrReviewService,
    OrderTimelineService,
    CheckoutService,
    RefundsService,
    RefundReconcileService,
  ],
})
export class OrdersModule {}
