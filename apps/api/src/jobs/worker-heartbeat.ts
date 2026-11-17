import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { writeFile } from 'node:fs/promises';
import IORedis from 'ioredis';
import {
  jobSuccessKey,
  WORKER_HEARTBEAT_FILE,
  WORKER_HEARTBEAT_KEY,
  WORKER_HEARTBEAT_TTL_MS,
  type JobName,
} from '../common/heartbeat';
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

  private connection(): IORedis {
    if (!this.redis) {
      // Offline queue on (the default): the first beat waits for the connection instead of failing.
      this.redis = new IORedis(this.config.requireRedisUrl(), { maxRetriesPerRequest: 1 });
      this.redis.on('error', (error: Error) => this.logger.debug(`Redis: ${error.message}`));
    }
    return this.redis;
  }

  async beat(now: number = Date.now()): Promise<void> {
    // The file is for the container health check, which has no Redis client.
    await writeFile(WORKER_HEARTBEAT_FILE, String(now)).catch(() => undefined);
    try {
      await this.connection().set(WORKER_HEARTBEAT_KEY, String(now), 'PX', WORKER_HEARTBEAT_TTL_MS);
    } catch (error) {
      this.logger.warn(`Heartbeat not written: ${(error as Error).message}`);
    }
  }

  /** After a job finished without error: readiness shows how long ago each job last succeeded. */
  async recordJobSuccess(name: JobName, now: number = Date.now()): Promise<void> {
    try {
      await this.connection().set(jobSuccessKey(name), String(now));
    } catch (error) {
      this.logger.warn(`Job success for ${name} not recorded: ${(error as Error).message}`);
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.redis?.quit().catch(() => this.redis?.disconnect());
  }
}
