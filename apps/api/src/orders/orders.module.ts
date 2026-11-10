import { Module } from '@nestjs/common';
import { ProvidersModule } from '../providers/providers.module';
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
  imports: [ProvidersModule],
  controllers: [OrdersController, MerchantOrdersController, CheckoutController],
  providers: [OrdersService, IdempotencyService, ExpiryService, ApiKeyGuard, UtrReviewService, CheckoutService],
})
export class OrdersModule {}
