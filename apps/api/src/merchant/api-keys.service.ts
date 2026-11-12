import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { ApiKey, Environment } from '@prisma/client';
import { hasVerifiedOwner } from '../auth/verified-owner';
import { randomHex, randomToken, sha256Hex } from '../common/crypto';
import { PrismaService } from '../prisma/prisma.service';

const KEY_PREFIX: Record<Environment, string> = { LIVE: 'live_', SANDBOX: 'test_' };
const SECRET_PREFIX: Record<Environment, string> = { LIVE: 'sk_live_', SANDBOX: 'sk_test_' };

@Injectable()
export class ApiKeysService {
  constructor(private readonly prisma: PrismaService) {}

  /** Creates a key. The secret is returned once and only its SHA-256 is stored. */
  async create(merchantId: string, environment: Environment) {
    if (environment === 'LIVE') {
      const merchant = await this.prisma.merchant.findUniqueOrThrow({ where: { id: merchantId } });
      if (merchant.status !== 'ACTIVE') {
        throw new ForbiddenException(
          'Live keys are available after your account is approved. Use sandbox keys until then.',
        );
      }
      if (!(await hasVerifiedOwner(this.prisma, merchantId))) {
        throw new ForbiddenException('Verify your email address before creating live keys.');
      }
    }

    const keyId = KEY_PREFIX[environment] + randomHex(12);
    const secret = SECRET_PREFIX[environment] + randomToken(32);
    const key = await this.prisma.apiKey.create({
      data: { merchantId, environment, prefix: keyId, secretHash: sha256Hex(secret) },
    });

    return { ...this.toApi(key), secret };
  }

  async list(merchantId: string) {
    const keys = await this.prisma.apiKey.findMany({
      where: { merchantId },
      orderBy: { createdAt: 'desc' },
    });
    return keys.map((key) => this.toApi(key));
  }

  async revoke(merchantId: string, id: string) {
    const { count } = await this.prisma.apiKey.updateMany({
      where: { id, merchantId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (count === 0) throw new NotFoundException('API key not found or already revoked.');
  }

  private toApi(key: ApiKey) {
    return {
      id: key.id,
      key: key.prefix,
      environment: key.environment.toLowerCase(),
      created_at: key.createdAt,
      last_used_at: key.lastUsedAt,
      revoked_at: key.revokedAt,
    };
  }
}
