import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import IORedis from 'ioredis';

/**
 * The API's Redis connection (rate-limit counters, readiness check). Commands fail at once while Redis is down
 * (no offline queue, one retry), so callers can fall back instead of hanging a payment request.
 */
@Injectable()
export class ApiRedis implements OnModuleDestroy {
  private readonly logger = new Logger(ApiRedis.name);
  readonly client: IORedis;

  constructor(config: ConfigService) {
    this.client = new IORedis(config.getOrThrow<string>('REDIS_URL'), {
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      connectTimeout: 2_000,
      commandTimeout: 500,
    });
    // ioredis reconnects by itself; without a listener every failed attempt would be an unhandled 'error' event.
    this.client.on('error', (error: Error) => this.logger.debug(`Redis: ${error.message}`));
  }

  async ping(): Promise<boolean> {
    try {
      return (await this.client.ping()) === 'PONG';
    } catch {
      return false;
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.client.quit().catch(() => this.client.disconnect());
  }
}
