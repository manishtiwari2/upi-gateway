import { ConflictException, Injectable, UnauthorizedException } from '@nestjs/common';
import type { ChangePasswordInput, LoginInput, SignupInput, UpdateProfileInput } from '@upi/shared';
import * as argon2 from 'argon2';
import { isUniqueViolation } from '../common/prisma-errors';
import { startOfIstMonth, startOfNextIstMonth } from '../common/time';
import { DEFAULT_PLAN } from '../plans/plans';
import { PrismaService } from '../prisma/prisma.service';
import { AccountEmailService } from './account-email.service';
import type { AuthUser, SessionMeta } from './auth.types';
import { SessionService } from './session.service';
import { TwoFactorService } from './two-factor.service';

@Injectable()
export class AuthService {
  // Hash of a random string; verified against when the email is unknown so
  // login takes the same time whether or not the account exists.
  private readonly dummyHash = argon2.hash('timing-equaliser-' + Math.random());

  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionService,
    private readonly accountEmail: AccountEmailService,
    private readonly twoFactor: TwoFactorService,
  ) {}

  async signup(input: SignupInput, meta: SessionMeta) {
    const passwordHash = await argon2.hash(input.password, { type: argon2.argon2id });

    try {
      const { user, merchantId } = await this.prisma.$transaction(async (tx) => {
        const merchant = await tx.merchant.create({ data: { name: input.business_name } });
        // Every merchant starts on the free plan. (A missing row also counts as free, see PlanService.)
        await tx.subscription.create({
          data: {
            merchantId: merchant.id,
            plan: DEFAULT_PLAN,
            periodStart: startOfIstMonth(),
            periodEnd: startOfNextIstMonth(),
          },
        });
        const created = await tx.user.create({
          data: {
            email: input.email,
            name: input.name,
            passwordHash,
            memberships: { create: { merchantId: merchant.id, role: 'OWNER' } },
          },
        });
        return { user: created, merchantId: merchant.id };
      });
      const session = await this.issueSession(user.id, merchantId, meta);
      await this.accountEmail.sendVerification(user.id).catch(() => undefined); // a mail problem must not fail signup
      return session;
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException('An account with this email already exists.');
      }
      throw error;
    }
  }

  async login(input: LoginInput, meta: SessionMeta) {
    const user = await this.prisma.user.findUnique({
      where: { email: input.email },
      include: { memberships: { orderBy: { createdAt: 'asc' }, take: 1 } },
    });
    const valid = user
      ? await argon2.verify(user.passwordHash, input.password)
      : (await argon2.verify(await this.dummyHash, input.password), false);

    const membership = user?.memberships[0];
    if (!user || !valid || !membership) {
      throw new UnauthorizedException('Invalid email or password.');
    }
    // With 2FA on, the right password only earns a short-lived challenge; the session comes after a valid code.
    if (user.totpEnabledAt) return this.twoFactor.createChallenge(user.id);
    return this.issueSession(user.id, membership.merchantId, meta);
  }

  async updateProfile(user: AuthUser, input: UpdateProfileInput) {
    const updated = await this.prisma.user.update({ where: { id: user.userId }, data: { name: input.name } });
    return { name: updated.name };
  }

  /** Changes the password and signs out every other device. The current session stays. */
  async changePassword(user: AuthUser, input: ChangePasswordInput): Promise<void> {
    const row = await this.prisma.user.findUniqueOrThrow({ where: { id: user.userId } });
    if (!(await argon2.verify(row.passwordHash, input.current_password))) {
      throw new UnauthorizedException('Current password is incorrect.');
    }
    const passwordHash = await argon2.hash(input.new_password, { type: argon2.argon2id });
    await this.prisma.user.update({ where: { id: user.userId }, data: { passwordHash } });
    await this.sessions.revokeOthers(user.userId, user.sessionId);
  }

  /** The token is returned here, once. It is never readable again (only its hash is stored). */
  private async issueSession(userId: string, merchantId: string, meta: SessionMeta) {
    const { token, expiresAt } = await this.sessions.create(userId, merchantId, meta);
    return { access_token: token, token_type: 'Bearer', expires_at: expiresAt.toISOString() };
  }
}
