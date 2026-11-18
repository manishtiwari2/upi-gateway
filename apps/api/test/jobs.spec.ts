import type { INestApplication, INestApplicationContext } from '@nestjs/common';
import { ModulesContainer } from '@nestjs/core';
import { SCHEDULER_NAME, SCHEDULER_TYPE } from '@nestjs/schedule/dist/schedule.constants';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { JobLock } from '../src/jobs/job-lock';
import { JobScheduler } from '../src/jobs/job-scheduler';
import { WorkerModule } from '../src/worker.module';
import { createApp } from './helpers';

/** Names of every method carrying a @Cron / @Interval / @Timeout decorator among the app's providers. */
function scheduledMethods(app: INestApplicationContext): string[] {
  const found: string[] = [];
  for (const module of app.get(ModulesContainer).values()) {
    for (const wrapper of module.providers.values()) {
      const instance = wrapper.instance as Record<string, unknown> | undefined;
      if (!instance || typeof instance !== 'object') continue;
      const prototype = Object.getPrototypeOf(instance) as Record<string, unknown>;
      for (const name of Object.getOwnPropertyNames(prototype)) {
        // Read the descriptor, not the property: some providers have getters that throw when called on a prototype.
        const method = Object.getOwnPropertyDescriptor(prototype, name)?.value as unknown;
        if (typeof method !== 'function' || Reflect.getMetadata(SCHEDULER_TYPE, method) === undefined) continue;
        found.push(`${wrapper.name as string}.${(Reflect.getMetadata(SCHEDULER_NAME, method) as string) ?? name}`);
      }
    }
  }
  return found.sort();
}

describe('Scheduled jobs', () => {
  let app: INestApplication;

  beforeAll(async () => ({ app } = await createApp()));
  afterAll(async () => app.close());

  it('the API process registers no intervals or crons', () => {
    expect(scheduledMethods(app)).toEqual([]);
  });

  it('the worker registers every job, all in JobScheduler', async () => {
    const worker = await Test.createTestingModule({ imports: [WorkerModule] }).compile();
    try {
      const methods = scheduledMethods(worker);
      expect(methods.every((method) => method.startsWith('JobScheduler.'))).toBe(true);
      expect(methods).toEqual(
        [
          'email-token-cleanup',
          'order-expiry',
          'provider-status-poll',
          'refund-reconcile',
          'session-cleanup',
          'webhook-retention',
          'worker-heartbeat',
        ].map((name) => `JobScheduler.${name}`),
      );
      expect(worker.get(JobScheduler)).toBeDefined();
    } finally {
      await worker.close();
    }
  });

  it('JobLock runs a job once when two workers tick at the same time, and releases it after', async () => {
    const config = new ConfigService({ DATABASE_URL: process.env.DATABASE_URL });
    const workerA = new JobLock(config);
    const workerB = new JobLock(config);
    try {
      let runs = 0;
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const job = async () => {
        runs += 1;
        await gate; // hold the lock until the other worker has tried
      };

      const first = workerA.run('test-job', job);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(await workerB.run('test-job', job)).toBe(false); // another worker
      expect(await workerA.run('test-job', job)).toBe(false); // the same worker, still running
      release();

      expect(await first).toBe(true);
      expect(runs).toBe(1);
      expect(await workerB.run('test-job', () => Promise.resolve())).toBe(true);
    } finally {
      await workerA.onModuleDestroy();
      await workerB.onModuleDestroy();
    }
  });
});
