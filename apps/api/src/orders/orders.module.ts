import { Module } from '@nestjs/common';
import { ProvidersModule } from '../providers/providers.module';
import { RefundReconcileService } from '../refunds/refund-reconcile.service';
import { RefundsController } from '../refunds/refunds.controller';
import { RefundsService } from '../refunds/refunds.service';
import { WebhookEventsModule } from '../webhooks/webhook-events.module';
import { ApiKeyGuard } from './api-key.guard';
import { CheckoutController } from './checkout.controller';
import { CheckoutService } from './checkout.service';
import { ExpiryService } from './expiry.service';
import { IdempotencyService } from './idempotency.service';
import { MerchantOrdersController } from './merchant-orders.controller';
import { OrdersController } from './orders.controller';
import { OrdersService } from './orders.service';
import { UtrReviewService } from './utr-review.service';

@Module({
  imports: [ProvidersModule, WebhookEventsModule],
  controllers: [OrdersController, MerchantOrdersController, CheckoutController, RefundsController],
  providers: [
    OrdersService,
    IdempotencyService,
    ExpiryService,
    ApiKeyGuard,
    UtrReviewService,
    CheckoutService,
    RefundsService,
    RefundReconcileService,
  ],
})
export class OrdersModule {}
