import { Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { Cron } from '@nestjs/schedule';
import { randomToken, sha256Hex } from '../common/crypto';
import { PrismaService } from '../prisma/prisma.service';
import type { AuthUser, SessionMeta } from './auth.types';

const DAY_MS = 24 * 60 * 60 * 1000;
export const SESSION_LIFETIME_MS = 7 * DAY_MS; // absolute
export const SESSION_IDLE_MS = 12 * 60 * 60 * 1000;
/** lastSeenAt is written at most this often, so reads stay cheap. */
const TOUCH_INTERVAL_MS = 60 * 1000;
const KEEP_FINISHED_MS = 30 * DAY_MS;
const MAX_USER_AGENT = 300;

/**
 * Dashboard sessions: opaque random tokens, only their SHA-256 is stored.
 * The raw token is returned once, from `create`, and never read back.
 */
@Injectable()
export class SessionService {
  constructor(private readonly prisma: PrismaService) {}

  async create(userId: string, merchantId: string, meta: SessionMeta = {}, twoFactorVerified = false) {
    const token = randomToken(32);
    const expiresAt = new Date(Date.now() + SESSION_LIFETIME_MS);
    await this.prisma.session.create({
      data: {
        userId,
        activeMerchantId: merchantId,
        tokenHash: sha256Hex(token),
        expiresAt,
        ip: meta.ip?.slice(0, 64),
        userAgent: meta.userAgent?.slice(0, MAX_USER_AGENT),
        twoFactorVerified,
      },
    });
    return { token, expiresAt };
  }

  /** Returns the signed-in user for a token, or null if it is unknown, revoked, expired, idle, or the user lost access. */
  async resolve(token: string): Promise<AuthUser | null> {
    const now = new Date();
    const session = await this.prisma.session.findUnique({
      where: { tokenHash: sha256Hex(token) },
      include: { user: true },
    });
    if (!session || session.revokedAt) return null;
    if (session.expiresAt <= now) return null;
    if (now.getTime() - session.lastSeenAt.getTime() > SESSION_IDLE_MS) return null;

    const membership = await this.prisma.membership.findUnique({
      where: { merchantId_userId: { merchantId: session.activeMerchantId, userId: session.userId } },
    });
    if (!membership) {
      // The user was removed from the merchant this session was acting for.
      await this.prisma.session.updateMany({ where: { id: session.id, revokedAt: null }, data: { revokedAt: now } });
      return null;
    }

    if (now.getTime() - session.lastSeenAt.getTime() > TOUCH_INTERVAL_MS) {
      await this.prisma.session.updateMany({
        where: { id: session.id, lastSeenAt: { lt: new Date(now.getTime() - TOUCH_INTERVAL_MS) } },
        data: { lastSeenAt: now },
      });
    }

    return {
      userId: session.userId,
      email: session.user.email,
      isAdmin: session.user.isAdmin,
      merchantId: session.activeMerchantId,
      role: membership.role,
      sessionId: session.id,
      twoFactorEnabled: session.user.totpEnabledAt !== null,
      twoFactorVerified: session.twoFactorVerified,
    };
  }

  /** Sessions that can still be used. Never includes tokens or hashes. */
  async list(userId: string, currentSessionId: string) {
    const now = new Date();
    const rows = await this.prisma.session.findMany({
      where: {
        userId,
        revokedAt: null,
        expiresAt: { gt: now },
        lastSeenAt: { gt: new Date(now.getTime() - SESSION_IDLE_MS) },
      },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((row) => ({
      id: row.id,
      created_at: row.createdAt,
      last_seen_at: row.lastSeenAt,
      expires_at: row.expiresAt,
      ip: row.ip,
      user_agent: row.userAgent,
      current: row.id === currentSessionId,
    }));
  }

  /** Revokes one of the user's own sessions. Another user's session id gives 404. */
  async revoke(userId: string, sessionId: string): Promise<void> {
    const { count } = await this.prisma.session.updateMany({
      where: { id: sessionId, userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (count === 0) throw new NotFoundException('Session not found.');
  }

  /** Logs out every device except the current one. Returns how many were ended. */
  async revokeOthers(userId: string, keepSessionId: string): Promise<number> {
    const { count } = await this.prisma.session.updateMany({
      where: { userId, revokedAt: null, id: { not: keepSessionId } },
      data: { revokedAt: new Date() },
    });
    return count;
  }

  /** Ends every session of the user (password reset). */
  async revokeAll(userId: string): Promise<number> {
    const { count } = await this.prisma.session.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return count;
  }

  /** Points a session at another merchant the user belongs to. Not a member = 404 (same as an unknown merchant). */
  async switchMerchant(user: AuthUser, merchantId: string) {
    const membership = await this.prisma.membership.findUnique({
      where: { merchantId_userId: { merchantId, userId: user.userId } },
      include: { merchant: true },
    });
    if (!membership) throw new NotFoundException('Merchant not found.');

    const { count } = await this.prisma.session.updateMany({
      where: { id: user.sessionId, userId: user.userId, revokedAt: null },
      data: { activeMerchantId: merchantId },
    });
    if (count === 0) throw new NotFoundException('Session not found.');
    return membership;
  }

  /**
   * The user left (or was removed from) a merchant: sessions that were acting for it move to the user's
   * oldest other merchant, or end if there is none. Runs inside the caller's transaction.
   */
  async detachFromMerchant(tx: Prisma.TransactionClient, userId: string, merchantId: string): Promise<void> {
    const where = { userId, activeMerchantId: merchantId, revokedAt: null };
    const next = await tx.membership.findFirst({
      where: { userId, merchantId: { not: merchantId } },
      orderBy: { createdAt: 'asc' },
    });
    if (next) {
      await tx.session.updateMany({ where, data: { activeMerchantId: next.merchantId } });
    } else {
      await tx.session.updateMany({ where, data: { revokedAt: new Date() } });
    }
  }

  /** Daily: forget sessions that ended a month ago. */
  @Cron('0 3 * * *')
  async deleteOldSessions(): Promise<number> {
    const cutoff = new Date(Date.now() - KEEP_FINISHED_MS);
    const { count } = await this.prisma.session.deleteMany({
      where: { OR: [{ expiresAt: { lt: cutoff } }, { revokedAt: { lt: cutoff } }] },
    });
    return count;
  }
}
