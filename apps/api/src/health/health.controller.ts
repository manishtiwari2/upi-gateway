import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { WORKER_HEARTBEAT_TTL_MS, WORKER_HEARTBEAT_KEY } from '../common/heartbeat';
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
   * worker requests still succeed (jobs and webhooks wait). Monitoring should alert on `worker: "stale"`.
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
    };
    if (database === 'down') throw new ServiceUnavailableException(body);
    return body;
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
