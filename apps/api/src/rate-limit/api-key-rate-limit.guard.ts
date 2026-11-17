import { CanActivate, ExecutionContext, HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import { throttlingDisabled } from '../common/throttle';
import type { ApiClient } from '../orders/api-key.guard';
import { ApiRedis } from './api-redis';
import { hitFixedWindow } from './fixed-window';

const WINDOW_MS = 60_000;
const OUTAGE_LOG_EVERY_MS = 60_000;

/**
 * Per-API-key limit from the merchant's plan (`apiRequestsPerMinute`). Must run AFTER ApiKeyGuard, which sets
 * `request.apiClient`. Sends X-RateLimit-Limit / -Remaining on every answer and Retry-After with the 429.
 *
 * If Redis is down the request is let through and an error is logged (at most once a minute): payments keep
 * working, and the per-IP limit still applies. This was a product decision.
 */
@Injectable()
export class ApiKeyRateLimitGuard implements CanActivate {
  private readonly logger = new Logger(ApiKeyRateLimitGuard.name);
  private lastOutageLog = 0;

  constructor(private readonly redis: ApiRedis) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (throttlingDisabled()) return true;
    const http = context.switchToHttp();
    const request = http.getRequest<Request & { apiClient?: ApiClient }>();
    const response = http.getResponse<Response>();
    const client = request.apiClient;
    if (!client) throw new Error('ApiKeyRateLimitGuard must run after ApiKeyGuard.');

    const limit = client.plan.limits.apiRequestsPerMinute;
    let hit;
    try {
      hit = await hitFixedWindow(this.redis.client, `ratelimit:apikey:${client.apiKeyId}`, WINDOW_MS);
    } catch (error) {
      const now = Date.now();
      if (now - this.lastOutageLog > OUTAGE_LOG_EVERY_MS) {
        this.lastOutageLog = now;
        this.logger.error(`Per-key rate limit skipped, Redis unavailable: ${(error as Error).message}`);
      }
      return true;
    }

    response.setHeader('X-RateLimit-Limit', String(limit));
    response.setHeader('X-RateLimit-Remaining', String(Math.max(0, limit - hit.count)));
    if (hit.count > limit) {
      response.setHeader('Retry-After', String(Math.max(1, Math.ceil(hit.resetInMs / 1000))));
      throw new HttpException(
        {
          statusCode: 429,
          message: 'Rate limit exceeded for this API key. Retry after the time in Retry-After.',
          error: 'Too Many Requests',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    return true;
  }
}
