import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { CommonModule } from './common/credentials-cipher.service';
import { PrismaModule } from './prisma/prisma.module';
import { WebhookDeliveryModule } from './webhooks/delivery/webhook-delivery.module';

/**
 * The worker process: webhook delivery only. It deliberately does not import AppModule, so the API's scheduled
 * jobs (order expiry, provider polling, refund reconcile) do not run here. Those stay in the API process for now
 * (Phase 6 follow-up: move them here).
 */
@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true }), PrismaModule, CommonModule, WebhookDeliveryModule],
})
export class WorkerModule {}
