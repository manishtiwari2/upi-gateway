import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { JOB_NAMES, jobSuccessKey, WORKER_HEARTBEAT_TTL_MS, WORKER_HEARTBEAT_KEY } from '../common/heartbeat';
import { PrismaService } from '../prisma/prisma.service';
import { ApiRedis } from '../rate-limit/api-redis';

@Controller('health')
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: ApiRedis,
  ) {}

  // Liveness: the process is up.
  @Get()
  live() {
    return { status: 'ok' };
  }

  /**
   * Readiness: 503 only when the database is down, because that is the only thing the API cannot serve without.
   * Redis and the worker are reported, not required: without Redis the per-key limit is skipped, and without a
   * worker requests still succeed (jobs and webhooks wait). Monitoring should alert on `worker: "stale"` and on
   * `jobs` ages: order-expiry and provider-status-poll older than ~5 minutes, daily cleanups older than ~25 hours.
   */
  @Get('ready')
  async ready() {
    let database: 'up' | 'down' = 'up';
    try {
      await this.prisma.$queryRaw`SELECT 1`;
    } catch {
      database = 'down';
    }
    const redisUp = await this.redis.ping();
    const heartbeatAgeSec = redisUp ? await this.heartbeatAgeSeconds() : null;
    const body = {
      status: database === 'up' ? 'ok' : 'error',
      database,
      redis: redisUp ? 'up' : 'down',
      worker: heartbeatAgeSec === null ? 'unknown' : heartbeatAgeSec * 1000 < WORKER_HEARTBEAT_TTL_MS ? 'up' : 'stale',
      worker_heartbeat_age_seconds: heartbeatAgeSec,
      jobs: redisUp ? await this.jobAgesSeconds() : null,
    };
    if (database === 'down') throw new ServiceUnavailableException(body);
    return body;
  }

  /** Seconds since each job last finished a run; null for a job that never ran (or when Redis cannot answer). */
  private async jobAgesSeconds(): Promise<Record<string, number | null> | null> {
    try {
      const values = await this.redis.client.mget(JOB_NAMES.map(jobSuccessKey));
      const now = Date.now();
      return Object.fromEntries(
        JOB_NAMES.map((name, i) => {
          const value = values[i];
          return [name, value ? Math.max(0, Math.round((now - Number(value)) / 1000)) : null];
        }),
      );
    } catch {
      return null;
    }
  }

  /** Seconds since a worker last beat; a missing key (no worker for a minute) counts as stale. */
  private async heartbeatAgeSeconds(): Promise<number | null> {
    try {
      const value = await this.redis.client.get(WORKER_HEARTBEAT_KEY);
      if (value === null) return Math.round(WORKER_HEARTBEAT_TTL_MS / 1000);
      return Math.max(0, Math.round((Date.now() - Number(value)) / 1000));
    } catch {
      return null;
    }
  }
}
