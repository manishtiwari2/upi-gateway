import { Injectable } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import type { EmailTokenPurpose, Prisma } from '@prisma/client';
import { randomToken, sha256Hex } from '../common/crypto';
import { PrismaService } from '../prisma/prisma.service';

type Db = PrismaService | Prisma.TransactionClient;

const HOUR_MS = 60 * 60 * 1000;
export const EMAIL_TOKEN_TTL_MS: Record<EmailTokenPurpose, number> = {
  EMAIL_VERIFY: 24 * HOUR_MS,
  PASSWORD_RESET: 30 * 60 * 1000,
};

/**
 * One-time link tokens: 32 random bytes, only the SHA-256 is stored, single use, expiring.
 * `consume` is one conditional UPDATE, so of two parallel uses exactly one wins.
 */
@Injectable()
export class EmailTokensService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Creates a token. The raw token is returned once. A new email-verification link ends the older ones. A new
   * password-reset link does NOT: otherwise anyone could ask for resets again and again and kill the real
   * owner's link before it is used. (Each reset link still works once and expires in 30 minutes, and a
   * successful reset ends all of them.)
   */
  async issue(userId: string, purpose: EmailTokenPurpose, db: Db = this.prisma): Promise<string> {
    const token = randomToken(32);
    const now = new Date();
    if (purpose === 'EMAIL_VERIFY') {
      await db.emailToken.updateMany({ where: { userId, purpose, usedAt: null }, data: { usedAt: now } });
    }
    await db.emailToken.create({
      data: {
        userId,
        purpose,
        tokenHash: sha256Hex(token),
        expiresAt: new Date(now.getTime() + EMAIL_TOKEN_TTL_MS[purpose]),
      },
    });
    return token;
  }

  /** Spends the token. Returns the user it belongs to, or null if unknown, used, expired or of another kind. */
  async consume(token: string, purpose: EmailTokenPurpose, db: Db = this.prisma): Promise<string | null> {
    const tokenHash = sha256Hex(token);
    const { count } = await db.emailToken.updateMany({
      where: { tokenHash, purpose, usedAt: null, expiresAt: { gt: new Date() } },
      data: { usedAt: new Date() },
    });
    if (count === 0) return null;
    const row = await db.emailToken.findUnique({ where: { tokenHash } });
    return row?.userId ?? null;
  }

  /** When the latest token of this kind was issued (for the "one email a minute" gap). */
  async lastIssuedAt(userId: string, purpose: EmailTokenPurpose): Promise<Date | null> {
    const row = await this.prisma.emailToken.findFirst({
      where: { userId, purpose },
      orderBy: { createdAt: 'desc' },
    });
    return row?.createdAt ?? null;
  }

  /** Daily: forget tokens that expired or were used a week ago. */
  @Cron('30 3 * * *')
  async deleteOld(): Promise<number> {
    const cutoff = new Date(Date.now() - 7 * 24 * HOUR_MS);
    const { count } = await this.prisma.emailToken.deleteMany({
      where: { OR: [{ expiresAt: { lt: cutoff } }, { usedAt: { lt: cutoff } }] },
    });
    return count;
  }
}
