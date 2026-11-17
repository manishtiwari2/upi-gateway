import { Module } from '@nestjs/common';
import { ApiKeyRateLimitGuard } from './api-key-rate-limit.guard';
import { ApiRedis } from './api-redis';

/** The API's Redis connection and the per-key rate limit guard. One ApiRedis per process (module singleton). */
@Module({
  providers: [ApiRedis, ApiKeyRateLimitGuard],
  exports: [ApiRedis, ApiKeyRateLimitGuard],
})
export class RateLimitModule {}
