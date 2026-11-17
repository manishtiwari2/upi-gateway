import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import IORedis from 'ioredis';
import { WORKER_HEARTBEAT_KEY, WORKER_HEARTBEAT_TTL_MS } from '../common/heartbeat';
import { DeliveryConfig } from '../webhooks/delivery/delivery-config';

/**
 * Proof of life for the worker: writes the time to a Redis key with a TTL. If every worker stops, the key ages
 * and then disappears, and the API's readiness check shows it. The connection is opened on the first beat only.
 */
@Injectable()
export class WorkerHeartbeat implements OnModuleDestroy {
  private readonly logger = new Logger(WorkerHeartbeat.name);
  private redis: IORedis | null = null;

  constructor(private readonly config: DeliveryConfig) {}

  async beat(now: number = Date.now()): Promise<void> {
    try {
      this.redis ??= new IORedis(this.config.requireRedisUrl(), { enableOfflineQueue: false, maxRetriesPerRequest: 1 });
      await this.redis.set(WORKER_HEARTBEAT_KEY, String(now), 'PX', WORKER_HEARTBEAT_TTL_MS);
    } catch (error) {
      this.logger.warn(`Heartbeat not written: ${(error as Error).message}`);
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.redis?.quit().catch(() => this.redis?.disconnect());
  }
}
