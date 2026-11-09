import { Module } from '@nestjs/common';
import { ApiKeyGuard } from './api-key.guard';
import { ExpiryService } from './expiry.service';
import { IdempotencyService } from './idempotency.service';
import { OrdersController } from './orders.controller';
import { OrdersService } from './orders.service';

@Module({
  controllers: [OrdersController],
  providers: [OrdersService, IdempotencyService, ExpiryService, ApiKeyGuard],
})
export class OrdersModule {}
