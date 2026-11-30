import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { MemberRole, Prisma } from '@prisma/client';
import type { AcceptInviteInput, InviteMemberInput, MemberRoleValue } from '@upi/shared';
import * as argon2 from 'argon2';
import type { AuthUser, SessionMeta } from '../auth/auth.types';
import { SessionService } from '../auth/session.service';
import { hasVerifiedOwner } from '../auth/verified-owner';
import { randomToken, sha256Hex } from '../common/crypto';
import { isUniqueViolation } from '../common/prisma-errors';
import { EmailService } from '../email/email.service';
import { inviteEmail } from '../email/email.templates';
import { PlanService } from '../plans/plan.service';
import { PrismaService } from '../prisma/prisma.service';

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const INVALID_INVITE = 'This invite is invalid, has expired, or was already used.';

const toRole = (role: MemberRoleValue): MemberRole => role.toUpperCase() as MemberRole;

/**
 * Team management for the active merchant. Every change that could affect ownership takes the merchant row
 * lock first, so "never remove the last owner" holds even when two requests race.
 */
@Injectable()
export class TeamService {
  private readonly webUrl: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionService,
    private readonly email: EmailService,
    private readonly plans: PlanService,
    config: ConfigService,
  ) {
    this.webUrl = (config.get<string>('PUBLIC_WEB_URL') ?? 'http://localhost:3000').replace(/\/$/, '');
  }

  // ── reading ────────────────────────────────────────────────────────────────

  async members(actor: AuthUser) {
    const rows = await this.prisma.membership.findMany({
      where: { merchantId: actor.merchantId },
      include: { user: true },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((m) => ({
      user_id: m.userId,
      name: m.user.name,
      email: m.user.email,
      role: m.role.toLowerCase(),
      joined_at: m.createdAt,
      you: m.userId === actor.userId,
    }));
  }

  /** Invites that are still waiting (not accepted, not revoked). Expired ones are shown as such. */
  async invites(actor: AuthUser) {
    const rows = await this.prisma.merchantInvite.findMany({
      where: { merchantId: actor.merchantId, acceptedAt: null, revokedAt: null },
      orderBy: { createdAt: 'desc' },
    });
    const now = Date.now();
    return rows.map((invite) => ({
      id: invite.id,
      email: invite.email,
      role: invite.role.toLowerCase(),
      status: invite.expiresAt.getTime() > now ? 'pending' : 'expired',
      created_at: invite.createdAt,
      expires_at: invite.expiresAt,
    }));
  }

  // ── inviting ───────────────────────────────────────────────────────────────

  /** Re-inviting the same email ends the older link and sends a new one. */
  async invite(actor: AuthUser, input: InviteMemberInput, ip?: string) {
    const token = randomToken(32);
    const role = toRole(input.role);

    const { invite, merchantName, inviterName } = await this.prisma.$transaction(async (tx) => {
      await this.lockMerchant(tx, actor.merchantId);
      const merchant = await tx.merchant.findUniqueOrThrow({ where: { id: actor.merchantId } });
      const inviter = await tx.user.findUniqueOrThrow({ where: { id: actor.userId } });

      // Invitations send email in our name to any address, so they need an owner who has proved their own inbox.
      if (!(await hasVerifiedOwner(tx, actor.merchantId))) {
        throw new ForbiddenException('Verify your email address before inviting people.');
      }
      const already = await tx.membership.findFirst({
        where: { merchantId: actor.merchantId, user: { email: input.email } },
      });
      if (already) throw new ConflictException('This person is already a member.');

      await tx.merchantInvite.updateMany({
        where: { merchantId: actor.merchantId, email: input.email, acceptedAt: null, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      // After the older invite for this address was ended, so re-inviting someone never counts them twice.
      await this.plans.assertCanAddTeamMember(tx, actor.merchantId, 'invite');
      const created = await tx.merchantInvite.create({
        data: {
          merchantId: actor.merchantId,
          email: input.email,
          role,
          invitedById: actor.userId,
          tokenHash: sha256Hex(token),
          expiresAt: new Date(Date.now() + INVITE_TTL_MS),
        },
      });
      await this.audit(
        tx,
        actor,
        'team.invite',
        actor.merchantId,
        { invite_id: created.id, email: input.email, role },
        ip,
      );
      return { invite: created, merchantName: merchant.name, inviterName: inviter.name };
    });

    // After the transaction: a mail problem must not undo the invite (the owner can invite again).
    await this.email.send(
      inviteEmail(
        input.email,
        inviterName,
        merchantName,
        input.role,
        `${this.webUrl}/invite/${encodeURIComponent(token)}`,
      ),
    );
    return {
      id: invite.id,
      email: invite.email,
      role: invite.role.toLowerCase(),
      status: 'pending',
      created_at: invite.createdAt,
      expires_at: invite.expiresAt,
    };
  }

  async revokeInvite(actor: AuthUser, inviteId: string, ip?: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.merchantInvite.updateMany({
        where: { id: inviteId, merchantId: actor.merchantId, acceptedAt: null, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      if (count === 0) throw new NotFoundException('Invite not found.');
      await this.audit(tx, actor, 'team.invite_revoke', actor.merchantId, { invite_id: inviteId }, ip);
    });
  }

  /** Public: what an invite link is for, so the page can say "Join Shop 1 as support". */
  async previewInvite(token: string) {
    const invite = await this.findOpenInvite(token);
    const account = await this.prisma.user.findUnique({ where: { email: invite.email }, select: { id: true } });
    return {
      merchant_name: invite.merchant.name,
      email: invite.email,
      role: invite.role.toLowerCase(),
      account_exists: account !== null,
      expires_at: invite.expiresAt,
    };
  }

  /**
   * Accepts an invite. An existing user must already be signed in with the invited email address; a new
   * person creates their account here (the link proves they own the inbox, so the email counts as verified).
   */
  async acceptInvite(input: AcceptInviteInput, signedIn: AuthUser | null, meta: SessionMeta) {
    const invite = await this.findOpenInvite(input.token);

    let newUserHash: string | null = null;
    if (signedIn) {
      if (signedIn.email.toLowerCase() !== invite.email) {
        throw new ForbiddenException('This invite was sent to a different email address.');
      }
    } else {
      const existing = await this.prisma.user.findUnique({ where: { email: invite.email }, select: { id: true } });
      if (existing) {
        throw new ConflictException({
          statusCode: 409,
          error: 'Conflict',
          code: 'login_required',
          message: 'You already have an account. Log in with this email address, then open the invite again.',
        });
      }
      if (!input.name || !input.password) {
        throw new BadRequestException('Name and password are required to create your account.');
      }
      newUserHash = await argon2.hash(input.password, { type: argon2.argon2id });
    }

    let userId: string;
    try {
      userId = await this.prisma.$transaction(async (tx) => {
        await this.lockMerchant(tx, invite.merchantId);

        // Spend the invite first: of two parallel accepts, exactly one gets past this line.
        const spent = await tx.merchantInvite.updateMany({
          where: { id: invite.id, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
          data: { acceptedAt: new Date() },
        });
        if (spent.count === 0) throw new NotFoundException(INVALID_INVITE);
        await this.plans.assertCanAddTeamMember(tx, invite.merchantId, 'accept');

        const user = signedIn
          ? await tx.user.findUniqueOrThrow({ where: { id: signedIn.userId } })
          : await tx.user.create({
              data: {
                email: invite.email,
                name: input.name as string,
                passwordHash: newUserHash as string,
                emailVerified: new Date(),
              },
            });
        if (signedIn && !user.emailVerified) {
          await tx.user.update({ where: { id: user.id }, data: { emailVerified: new Date() } });
        }

        const already = await tx.membership.findUnique({
          where: { merchantId_userId: { merchantId: invite.merchantId, userId: user.id } },
        });
        if (already) throw new ConflictException('You are already a member of this merchant.');
        await tx.membership.create({ data: { merchantId: invite.merchantId, userId: user.id, role: invite.role } });

        await tx.auditLog.create({
          data: {
            actorId: user.id,
            actorEmail: user.email,
            action: 'team.invite_accept',
            targetType: 'merchant',
            targetId: invite.merchantId,
            metadata: { invite_id: invite.id, role: invite.role },
            ip: meta.ip,
          },
        });
        return user.id;
      });
    } catch (error) {
      // Someone created an account with this email between our check and now.
      if (!signedIn && isUniqueViolation(error)) {
        throw new ConflictException({
          statusCode: 409,
          error: 'Conflict',
          code: 'login_required',
          message: 'You already have an account. Log in with this email address, then open the invite again.',
        });
      }
      throw error;
    }

    const joined = { merchant: { id: invite.merchantId, name: invite.merchant.name }, role: invite.role.toLowerCase() };
    if (signedIn) return joined;

    const { token, expiresAt } = await this.sessions.create(userId, invite.merchantId, meta);
    return { ...joined, access_token: token, token_type: 'Bearer', expires_at: expiresAt.toISOString() };
  }

  // ── changing the team ──────────────────────────────────────────────────────

  async changeRole(actor: AuthUser, userId: string, roleValue: MemberRoleValue, ip?: string) {
    const role = toRole(roleValue);
    return this.prisma.$transaction(async (tx) => {
      await this.lockMerchant(tx, actor.merchantId);
      const membership = await this.findMembership(tx, actor.merchantId, userId);
      if (membership.role !== role) {
        if (membership.role === 'OWNER') await this.assertAnotherOwner(tx, actor.merchantId, userId);
        await tx.membership.update({ where: { id: membership.id }, data: { role } });
        await this.audit(
          tx,
          actor,
          'team.role_change',
          actor.merchantId,
          { user_id: userId, email: membership.user.email, from: membership.role, to: role },
          ip,
        );
      }
      return { user_id: userId, email: membership.user.email, role: role.toLowerCase() };
    });
  }

  /** An owner removing a member. Removing yourself is the same as leaving. */
  async removeMember(actor: AuthUser, userId: string, ip?: string): Promise<void> {
    await this.detach(actor, userId, userId === actor.userId ? 'team.leave' : 'team.member_remove', ip);
  }

  async leave(actor: AuthUser, ip?: string): Promise<void> {
    await this.detach(actor, actor.userId, 'team.leave', ip);
  }

  // ── internals ──────────────────────────────────────────────────────────────

  private async detach(actor: AuthUser, userId: string, action: string, ip?: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await this.lockMerchant(tx, actor.merchantId);
      const membership = await this.findMembership(tx, actor.merchantId, userId);
      if (membership.role === 'OWNER') await this.assertAnotherOwner(tx, actor.merchantId, userId);

      await tx.membership.delete({ where: { id: membership.id } });
      // The audit's user foreign key must be checked before locking sessions, as in password changes.
      await this.audit(
        tx,
        actor,
        action,
        actor.merchantId,
        { user_id: userId, email: membership.user.email, role: membership.role },
        ip,
      );
      await this.sessions.detachFromMerchant(tx, userId, actor.merchantId);
    });
  }

  private async findOpenInvite(token: string) {
    const invite = await this.prisma.merchantInvite.findUnique({
      where: { tokenHash: sha256Hex(token) },
      include: { merchant: true },
    });
    if (!invite || invite.acceptedAt || invite.revokedAt || invite.expiresAt <= new Date()) {
      throw new NotFoundException(INVALID_INVITE);
    }
    return invite;
  }

  /** The target must belong to the ACTIVE merchant; another merchant's user is simply "not found". */
  private async findMembership(tx: Prisma.TransactionClient, merchantId: string, userId: string) {
    const membership = await tx.membership.findUnique({
      where: { merchantId_userId: { merchantId, userId } },
      include: { user: true },
    });
    if (!membership) throw new NotFoundException('Member not found.');
    return membership;
  }

  private async assertAnotherOwner(tx: Prisma.TransactionClient, merchantId: string, excludingUserId: string) {
    const others = await tx.membership.count({
      where: { merchantId, role: 'OWNER', userId: { not: excludingUserId } },
    });
    if (others === 0) throw new UnprocessableEntityException('A merchant must keep at least one owner.');
  }

  private async lockMerchant(tx: Prisma.TransactionClient, merchantId: string) {
    await tx.$queryRaw`SELECT id FROM "Merchant" WHERE id = ${merchantId} FOR UPDATE`;
  }

  private audit(
    tx: Prisma.TransactionClient,
    actor: AuthUser,
    action: string,
    merchantId: string,
    metadata: Prisma.InputJsonObject,
    ip?: string,
  ) {
    return tx.auditLog.create({
      data: {
        actorId: actor.userId,
        actorEmail: actor.email,
        action,
        targetType: 'merchant',
        targetId: merchantId,
        metadata,
        ip,
      },
    });
  }
}
