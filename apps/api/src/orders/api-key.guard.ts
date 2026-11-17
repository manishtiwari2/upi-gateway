import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import type { Environment, Merchant } from '@prisma/client';
import type { Request } from 'express';
import { safeEqualHex, sha256Hex } from '../common/crypto';
import { planFromName, type Plan } from '../plans/plans';
import { PrismaService } from '../prisma/prisma.service';

export interface ApiClient {
  merchant: Merchant;
  environment: Environment;
  apiKeyId: string;
  /** The merchant's plan, read with the key (no extra query) for the per-key rate limit. */
  plan: Plan;
}

const LAST_USED_WRITE_INTERVAL_MS = 60_000;

/** Merchant server-to-server auth: `X-Api-Key: live_...` + `X-Api-Secret: sk_live_...`. */
@Injectable()
export class ApiKeyGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request & { apiClient?: ApiClient }>();
    const keyId = request.header('x-api-key') ?? '';
    const secret = request.header('x-api-secret') ?? '';

    const key = keyId
      ? await this.prisma.apiKey.findUnique({
          where: { prefix: keyId },
          include: { merchant: { include: { subscription: { select: { plan: true } } } } },
        })
      : null;

    // Hash even when the key is unknown so timing does not reveal valid key ids.
    const secretHash = sha256Hex(secret);
    if (!key || key.revokedAt || !secret || !safeEqualHex(key.secretHash, secretHash)) {
      throw new UnauthorizedException('Invalid API key or secret.');
    }

    if (key.merchant.status === 'SUSPENDED') {
      throw new ForbiddenException('Merchant account is suspended.');
    }
    if (key.environment === 'LIVE' && key.merchant.status !== 'ACTIVE') {
      throw new ForbiddenException('Live API access requires an approved account.');
    }

    const now = Date.now();
    if (!key.lastUsedAt || now - key.lastUsedAt.getTime() > LAST_USED_WRITE_INTERVAL_MS) {
      await this.prisma.apiKey.update({
        where: { id: key.id },
        data: { lastUsedAt: new Date(now), lastUsedIp: request.ip },
      });
    }

    const { subscription, ...merchant } = key.merchant;
    request.apiClient = {
      merchant,
      environment: key.environment,
      apiKeyId: key.id,
      plan: planFromName(subscription?.plan),
    };
    return true;
  }
}
