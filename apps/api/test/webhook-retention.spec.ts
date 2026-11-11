import type { INestApplication } from '@nestjs/common';
import type { OutboxStatus } from '@prisma/client';
import { Test, type TestingModule } from '@nestjs/testing';
import { CredentialsCipher } from '../src/common/credentials-cipher.service';
import type { PrismaService } from '../src/prisma/prisma.service';
import { Clock } from '../src/webhooks/delivery/delivery-config';
import { WebhookRetentionService } from '../src/webhooks/delivery/webhook-retention.service';
import { WorkerModule } from '../src/worker.module';
import { createApp, resetDatabase, signup } from './helpers';

const DAY_MS = 24 * 60 * 60 * 1000;

describe('Webhook cleanup (daily retention job)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let worker: TestingModule;
  let retention: WebhookRetentionService;
  let endpointId: string;
  let seq = 0;

  beforeAll(async () => {
    ({ app, prisma } = await createApp());
    worker = await Test.createTestingModule({ imports: [WorkerModule] }).compile();
    await worker.init();
    retention = worker.get(WebhookRetentionService);
  });
  afterAll(async () => {
    await worker.close();
    await app.close();
  });
  beforeEach(async () => {
    await resetDatabase(prisma);
    const { merchantId } = await signup(app);
    const endpoint = await prisma.webhookEndpoint.create({
      data: {
        merchantId,
        environment: 'LIVE',
        url: 'https://merchant.example.com/hook',
        secretEnc: app.get(CredentialsCipher).encrypt('whsec_retention_test'),
      },
    });
    endpointId = endpoint.id;
  });

  const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS);

  /** An outbox row whose last change was `days` ago, with one delivery attempt. */
  async function row(status: OutboxStatus, days: number) {
    seq += 1;
    return prisma.webhookOutbox.create({
      data: {
        eventId: `evt_retention_${seq}`,
        eventType: 'order.paid',
        webhookEndpointId: endpointId,
        body: '{}',
        status,
        updatedAt: daysAgo(days),
        deliveries: { create: { attempt: 1, success: status === 'DELIVERED' } },
      },
    });
  }
  const exists = async (id: string) => (await prisma.webhookOutbox.count({ where: { id } })) === 1;

  it('deletes delivered rows after 30 days and failed rows after 90, with their attempts', async () => {
    const oldDelivered = await row('DELIVERED', 31);
    const freshDelivered = await row('DELIVERED', 29);
    const oldFailed = await row('FAILED', 91);
    const midFailed = await row('FAILED', 60); // older than 30 days but inside the failed window
    const oldPending = await row('PENDING', 200); // owed deliveries are never deleted

    const result = await retention.cleanupOnce();

    expect(result).toEqual({ delivered: 1, failed: 1 });
    expect(await exists(oldDelivered.id)).toBe(false);
    expect(await exists(oldFailed.id)).toBe(false);
    expect(await exists(freshDelivered.id)).toBe(true);
    expect(await exists(midFailed.id)).toBe(true);
    expect(await exists(oldPending.id)).toBe(true);
    // The attempts of deleted events are gone; the others keep theirs.
    expect(await prisma.webhookDelivery.count({ where: { outboxId: oldDelivered.id } })).toBe(0);
    expect(await prisma.webhookDelivery.count({ where: { outboxId: oldFailed.id } })).toBe(0);
    expect(await prisma.webhookDelivery.count({ where: { outboxId: freshDelivered.id } })).toBe(1);
    expect(await prisma.webhookDelivery.count()).toBe(3);
  });

  it('uses the time of the last change: a resent old event is kept', async () => {
    const old = await row('DELIVERED', 100);
    await prisma.webhookOutbox.update({ where: { id: old.id }, data: { lastError: null } }); // touches updatedAt
    expect(await retention.cleanupOnce()).toEqual({ delivered: 0, failed: 0 });
    expect(await exists(old.id)).toBe(true);
  });

  it('works through more than one batch of 1000', async () => {
    const data = Array.from({ length: 1100 }, (_, i) => ({
      eventId: `evt_bulk_${i}`,
      eventType: 'order.paid',
      webhookEndpointId: endpointId,
      body: '{}',
      status: 'DELIVERED' as const,
      updatedAt: daysAgo(45),
    }));
    await prisma.webhookOutbox.createMany({ data });
    const keep = await row('DELIVERED', 1);

    const result = await retention.cleanupOnce();

    expect(result.delivered).toBe(1100);
    expect(await prisma.webhookOutbox.count()).toBe(1);
    expect(await exists(keep.id)).toBe(true);
  }, 60_000);

  it('reads the clock it is given and does nothing on an empty table', async () => {
    expect(await retention.cleanupOnce()).toEqual({ delivered: 0, failed: 0 });
    const delivered = await row('DELIVERED', 1);
    const later = new Date(Date.now() + 31 * DAY_MS);
    const mod = await Test.createTestingModule({ imports: [WorkerModule] })
      .overrideProvider(Clock)
      .useValue({ now: () => later })
      .compile();
    await mod.init();
    try {
      expect(await mod.get(WebhookRetentionService).cleanupOnce()).toEqual({ delivered: 1, failed: 0 });
      expect(await exists(delivered.id)).toBe(false);
    } finally {
      await mod.close();
    }
  });

  it('the scheduled tick does nothing when NODE_ENV is test', async () => {
    const old = await row('DELIVERED', 40);
    await retention.tick();
    expect(await exists(old.id)).toBe(true);
  });
});
