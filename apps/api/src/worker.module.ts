import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { CommonModule } from './common/credentials-cipher.service';
import { validateEnv, workerEnvSchema } from './config/env';
import { JobsModule } from './jobs/jobs.module';
import { LoggingModule } from './logging/logging.module';
import { PrismaModule } from './prisma/prisma.module';
import { WebhookDeliveryModule } from './webhooks/delivery/webhook-delivery.module';

/**
 * The worker process: webhook delivery and every scheduled job (JobsModule). It deliberately does not import
 * AppModule, so it serves no HTTP routes; the API in turn runs no timers.
 */
@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnv(workerEnvSchema) }),
    LoggingModule,
    PrismaModule,
    CommonModule,
    WebhookDeliveryModule,
    JobsModule,
  ],
})
export class WorkerModule {}
