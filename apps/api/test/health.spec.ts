import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { HealthController } from '../src/health/health.controller';
import { PrismaService } from '../src/prisma/prisma.service';
import { ApiRedis } from '../src/rate-limit/api-redis';

describe('HealthController', () => {
  let app: INestApplication;
  const prisma = { $queryRaw: jest.fn() };
  const redis = {
    ping: jest.fn().mockResolvedValue(true),
    client: { get: jest.fn(), mget: jest.fn().mockResolvedValue([]) },
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [HealthController],
      providers: [
        { provide: PrismaService, useValue: prisma },
        { provide: ApiRedis, useValue: redis },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('v1');
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('GET /v1/health returns ok', async () => {
    await request(app.getHttpServer()).get('/v1/health').expect(200, { status: 'ok' });
  });

  it('GET /v1/health/ready returns 200 when the database answers', async () => {
    prisma.$queryRaw.mockResolvedValueOnce([{ '?column?': 1 }]);
    redis.client.get.mockResolvedValueOnce(String(Date.now() - 5_000));
    await request(app.getHttpServer())
      .get('/v1/health/ready')
      .expect(200, {
        status: 'ok',
        database: 'up',
        redis: 'up',
        worker: 'up',
        worker_heartbeat_age_seconds: 5,
        jobs: {
          'order-expiry': null,
          'provider-status-poll': null,
          'refund-reconcile': null,
          'session-cleanup': null,
          'email-token-cleanup': null,
          'webhook-retention': null,
        },
      });
  });

  it('reports a stale worker and Redis down without failing readiness', async () => {
    prisma.$queryRaw.mockResolvedValueOnce([{ '?column?': 1 }]);
    redis.client.get.mockResolvedValueOnce(null);
    let res = await request(app.getHttpServer()).get('/v1/health/ready').expect(200);
    expect(res.body).toMatchObject({ worker: 'stale' });

    prisma.$queryRaw.mockResolvedValueOnce([{ '?column?': 1 }]);
    redis.ping.mockResolvedValueOnce(false);
    res = await request(app.getHttpServer()).get('/v1/health/ready').expect(200);
    expect(res.body).toMatchObject({ redis: 'down', worker: 'unknown', worker_heartbeat_age_seconds: null });
  });

  it('GET /v1/health/ready returns 503 when the database is down', async () => {
    prisma.$queryRaw.mockRejectedValueOnce(new Error('connection refused'));
    await request(app.getHttpServer()).get('/v1/health/ready').expect(503);
  });
});
