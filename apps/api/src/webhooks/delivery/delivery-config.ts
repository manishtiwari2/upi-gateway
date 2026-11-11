import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/** Wait after failed attempt 1, 2, 3 ...; when the list runs out the event is FAILED (8 attempts in all). */
export const DEFAULT_RETRY_SCHEDULE_SECONDS = [60, 300, 1800, 7200, 21_600, 43_200, 86_400];

/** The clock the delivery code reads. Tests replace it so retry schedules need no real waiting. */
@Injectable()
export class Clock {
  now(): Date {
    return new Date();
  }
}

function positiveInt(raw: unknown, fallback: number, name: string): number {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) throw new Error(`${name} must be a whole number of 1 or more.`);
  return value;
}

export function parseRetrySchedule(raw: string | undefined): number[] {
  if (!raw) return DEFAULT_RETRY_SCHEDULE_SECONDS;
  const parts = raw.split(',').map((part) => Number(part.trim()));
  if (parts.length === 0 || parts.some((seconds) => !Number.isInteger(seconds) || seconds < 1)) {
    throw new Error(
      'WEBHOOK_RETRY_SCHEDULE_SECONDS must be a comma-separated list of whole seconds, e.g. 60,300,1800.',
    );
  }
  return parts;
}

/** Everything the worker can be tuned with. Read once, validated on start. */
@Injectable()
export class DeliveryConfig {
  readonly redisUrl: string | undefined;
  readonly queueName: string;
  readonly concurrency: number;
  readonly retryScheduleSeconds: number[];
  readonly timeoutMs: number;
  readonly relayIntervalMs: number;
  readonly relayBatchSize = 100;
  /** How long a row stays claimed (queued or being sent) before the relay may queue it again. */
  readonly claimLeaseMs: number;
  readonly responseBodyLimit = 2048;

  constructor(config: ConfigService) {
    this.redisUrl = config.get<string>('REDIS_URL');
    this.queueName = config.get<string>('WEBHOOK_QUEUE_NAME') || 'webhook-delivery';
    this.concurrency = positiveInt(config.get('WEBHOOK_WORKER_CONCURRENCY'), 10, 'WEBHOOK_WORKER_CONCURRENCY');
    this.retryScheduleSeconds = parseRetrySchedule(config.get<string>('WEBHOOK_RETRY_SCHEDULE_SECONDS'));
    this.timeoutMs = positiveInt(config.get('WEBHOOK_TIMEOUT_MS'), 10_000, 'WEBHOOK_TIMEOUT_MS');
    this.relayIntervalMs = positiveInt(config.get('WEBHOOK_RELAY_INTERVAL_MS'), 2000, 'WEBHOOK_RELAY_INTERVAL_MS');
    this.claimLeaseMs = positiveInt(config.get('WEBHOOK_CLAIM_LEASE_MS'), 60_000, 'WEBHOOK_CLAIM_LEASE_MS');
  }

  /** The lease while a worker sends: the request timeout plus room to write the result down. */
  get sendLeaseMs(): number {
    return this.timeoutMs + 30_000;
  }

  /** Throws unless REDIS_URL is set and looks like a Redis URL. Called when the worker starts. */
  requireRedisUrl(): string {
    if (!this.redisUrl) throw new Error('REDIS_URL is required to run the webhook worker.');
    if (!/^rediss?:\/\//.test(this.redisUrl)) throw new Error('REDIS_URL must start with redis:// or rediss://.');
    return this.redisUrl;
  }
}
