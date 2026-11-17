import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AuthModule } from './auth/auth.module';
import { CommonModule } from './common/credentials-cipher.service';
import { RequestIdExceptionFilter } from './common/request-id.filter';
import { throttlingDisabled } from './common/throttle';
import { apiEnvSchema, validateEnv } from './config/env';
import { EmailModule } from './email/email.module';
import { HealthController } from './health/health.controller';
import { LoggingModule } from './logging/logging.module';
import { MerchantModule } from './merchant/merchant.module';
import { OpenApiModule } from './openapi/openapi.module';
import { OrdersModule } from './orders/orders.module';
import { PlansModule } from './plans/plans.module';
import { PrismaModule } from './prisma/prisma.module';
import { RateLimitModule } from './rate-limit/rate-limit.module';
import { TeamModule } from './team/team.module';
import { WebhooksModule } from './webhooks/webhooks.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnv(apiEnvSchema) }),
    // Per-IP limit across the API; auth routes set a tighter limit.
    ThrottlerModule.forRoot({
      throttlers: [{ name: 'default', ttl: 60_000, limit: 600 }],
      skipIf: () => throttlingDisabled(),
    }),
    LoggingModule,
    PrismaModule,
    CommonModule,
    EmailModule,
    PlansModule,
    AuthModule,
    MerchantModule,
    TeamModule,
    OrdersModule,
    WebhooksModule,
    OpenApiModule,
    // The API's Redis connection, for the readiness check (HealthController lives here).
    RateLimitModule,
  ],
  controllers: [HealthController],
  providers: [
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_FILTER, useClass: RequestIdExceptionFilter },
  ],
})
export class AppModule {}
