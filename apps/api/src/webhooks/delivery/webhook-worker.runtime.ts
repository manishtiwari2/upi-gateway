import { BeforeApplicationShutdown, Injectable, Logger } from '@nestjs/common';
import { Worker } from 'bullmq';
import type IORedis from 'ioredis';
import { DeliveryConfig } from './delivery-config';
import { WebhookDeliveryService, type DeliveryJob } from './webhook-delivery.service';
import { WebhookQueue } from './webhook-queue';
import { WebhookRelayService } from './webhook-relay.service';

/**
 * Runs the two loops of a webhook worker process: the BullMQ worker that delivers, and the relay that feeds it.
 * Started explicitly (`start()`, from worker.ts), never by merely importing the module, so tests and the API
 * process never deliver by accident. `stop()` is graceful: stop claiming, let in-flight sends finish.
 */
@Injectable()
export class WebhookWorkerRuntime implements BeforeApplicationShutdown {
  private readonly logger = new Logger(WebhookWorkerRuntime.name);
  private worker: Worker<DeliveryJob> | null = null;
  private workerConnection: IORedis | null = null;
  private timer: NodeJS.Timeout | null = null;
  private pass: Promise<unknown> = Promise.resolve();
  private stopping = false;

  constructor(
    private readonly config: DeliveryConfig,
    private readonly delivery: WebhookDeliveryService,
    private readonly relay: WebhookRelayService,
    private readonly queue: WebhookQueue,
  ) {}

  /** Throws (so the process exits) when REDIS_URL is missing or malformed. */
  async start(): Promise<void> {
    this.config.requireRedisUrl();
    this.stopping = false;

    this.workerConnection = this.queue.createConnection();
    this.worker = new Worker<DeliveryJob>(
      this.config.queueName,
      async (job) => {
        try {
          await this.delivery.deliver(job.data);
        } catch (error) {
          // Never fail the job: the row is the source of truth and the relay will queue it again.
          this.logger.error(`Webhook ${job.data.outboxId} could not be delivered: ${(error as Error).message}`);
        }
      },
      { connection: this.workerConnection, concurrency: this.config.concurrency },
    );
    this.worker.on('error', (error) => this.logger.error(`Queue worker error: ${error.message}`));

    this.timer = setInterval(() => void this.tick(), this.config.relayIntervalMs);
    await this.tick();
    this.logger.log(`Webhook worker started (concurrency ${this.config.concurrency}).`);
  }

  /** Relay one pass now, unless one is already running. */
  private tick(): Promise<unknown> {
    if (this.stopping) return this.pass;
    this.pass = this.pass.then(() =>
      this.relay.relayOnce().catch((error: Error) => this.logger.error(`Relay pass failed: ${error.message}`)),
    );
    return this.pass;
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.pass; // a relay pass in progress finishes; no new one starts
    await this.worker?.close(); // waits for sends that are in flight
    this.workerConnection?.disconnect();
    await this.queue.close();
    this.worker = null;
    this.workerConnection = null;
    this.logger.log('Webhook worker stopped.');
  }

  async beforeApplicationShutdown(): Promise<void> {
    await this.stop();
  }
}
