import type { ExecutionContext, INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { ApiClient } from '../src/orders/api-key.guard';
import { PLANS } from '../src/plans/plans';
import type { PrismaService } from '../src/prisma/prisma.service';
import { ApiKeyRateLimitGuard } from '../src/rate-limit/api-key-rate-limit.guard';
import type { ApiRedis } from '../src/rate-limit/api-redis';
import { asKey, createApp, createKey, resetDatabase, signup } from './helpers';

describe('Per-API-key rate limit', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const throttleSetting = process.env.THROTTLE_DISABLED;

  beforeAll(async () => ({ app, prisma } = await createApp()));
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase(prisma);
    delete process.env.THROTTLE_DISABLED; // the guard reads it per request; the per-IP limit (600/min) stays above
  });
  afterEach(() => {
    process.env.THROTTLE_DISABLED = throttleSetting;
  });

  it('answers 429 with Retry-After once the plan limit is used up, per key', async () => {
    const owner = await signup(app, { plan: 'free' });
    const key = await createKey(app, owner.token, 'sandbox');
    const limit = PLANS.free.limits.apiRequestsPerMinute;

    for (let i = 0; i < limit; i++) {
      const res = await asKey(request(app.getHttpServer()).get('/v1/orders'), key).expect(200);
      expect(res.headers['x-ratelimit-limit']).toBe(String(limit));
      expect(res.headers['x-ratelimit-remaining']).toBe(String(limit - i - 1));
    }

    const blocked = await asKey(request(app.getHttpServer()).get('/v1/orders'), key).expect(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    expect(Number(blocked.headers['retry-after'])).toBeLessThanOrEqual(60);
    expect(blocked.body.message).toMatch(/Rate limit exceeded/);

    // Another key of the same merchant has its own count.
    const other = await createKey(app, owner.token, 'sandbox');
    await asKey(request(app.getHttpServer()).get('/v1/orders'), other).expect(200);
  }, 60_000);

  it('uses the higher limit of a paid plan', async () => {
    const owner = await signup(app, { plan: 'pro' });
    const key = await createKey(app, owner.token, 'sandbox');
    const res = await asKey(request(app.getHttpServer()).get('/v1/orders'), key).expect(200);
    expect(res.headers['x-ratelimit-limit']).toBe(String(PLANS.pro.limits.apiRequestsPerMinute));
  });

  it('lets the request through when Redis is down', async () => {
    const brokenRedis = { client: { eval: () => Promise.reject(new Error('Connection is closed.')) } };
    const guard = new ApiKeyRateLimitGuard(brokenRedis as unknown as ApiRedis);
    const apiClient = { apiKeyId: 'k1', plan: PLANS.free } as unknown as ApiClient;
    const setHeader = jest.fn();
    const context = {
      switchToHttp: () => ({ getRequest: () => ({ apiClient }), getResponse: () => ({ setHeader }) }),
    } as unknown as ExecutionContext;

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(setHeader).not.toHaveBeenCalled();
  });
});
