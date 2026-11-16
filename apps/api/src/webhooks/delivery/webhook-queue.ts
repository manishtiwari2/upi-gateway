import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import IORedis from 'ioredis';
import { DeliveryConfig } from './delivery-config';
import type { DeliveryJob } from './webhook-delivery.service';

/**
 * The BullMQ queue. It only carries "please deliver outbox row X" nudges; losing every job (Redis wiped) loses
 * nothing, because the relay queues rows that are still due again.
 */
@Injectable()
export class WebhookQueue implements OnModuleDestroy {
  private connection: IORedis | null = null;
  private queue: Queue<DeliveryJob> | null = null;

  constructor(private readonly config: DeliveryConfig) {}

  /** A new Redis connection the way BullMQ workers need it (no per-request retry limit). */
  createConnection(): IORedis {
    return new IORedis(this.config.requireRedisUrl(), { maxRetriesPerRequest: null });
  }

  /** `jobId` is the outbox row id, so queuing the same row twice is ignored while its job exists. */
  async add(job: DeliveryJob): Promise<void> {
    if (!this.queue) {
      this.connection = this.createConnection();
      this.queue = new Queue<DeliveryJob>(this.config.queueName, { connection: this.connection });
    }
    await this.queue.add('deliver', job, { jobId: job.outboxId, removeOnComplete: true, removeOnFail: true });
  }

  async close(): Promise<void> {
    await this.queue?.close();
    this.connection?.disconnect();
    this.queue = null;
    this.connection = null;
  }

  /** Release the Redis connection whenever the module shuts down, even if nobody called close(). */
  async onModuleDestroy(): Promise<void> {
    await this.close();
  }
}
