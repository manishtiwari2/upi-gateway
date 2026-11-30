import { ConflictException, Injectable, UnauthorizedException } from '@nestjs/common';
import type { ChangePasswordInput, LoginInput, SignupInput, UpdateProfileInput } from '@upi/shared';
import * as argon2 from 'argon2';
import { isUniqueViolation } from '../common/prisma-errors';
import { startOfIstMonth, startOfNextIstMonth } from '../common/time';
import { DEFAULT_PLAN } from '../plans/plans';
import { PrismaService } from '../prisma/prisma.service';
import { AccountEmailService } from './account-email.service';
import type { AuthUser, SessionMeta } from './auth.types';
import { checkCurrentPassword, lockUser, MAX_PASSWORD_TRIES, PASSWORD_WINDOW_MINUTES } from './current-password';
import { SessionService } from './session.service';
import { TwoFactorService } from './two-factor.service';

/** Sign-in tries per account in one window; more get "Invalid email or password." until the window ends. */
export const MAX_LOGIN_TRIES = MAX_PASSWORD_TRIES;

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
    // Count before checking the password. Unknown emails take the same database round trip without updating a user.
    const tries = await this.countLoginTry(user?.id ?? null);
    const valid = user
      ? await argon2.verify(user.passwordHash, input.password)
      : (await argon2.verify(await this.dummyHash, input.password), false);

    const membership = user?.memberships[0];
    // A locked account gets the same answer as a wrong password, so the limit does not reveal that it exists.
    if (!user || !valid || !membership || tries === undefined || tries > MAX_LOGIN_TRIES) {
      throw new UnauthorizedException('Invalid email or password.');
    }
    await this.prisma.user.update({ where: { id: user.id }, data: { loginFailCount: 0, loginFailWindowStart: null } });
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
    const changed = await this.prisma.$transaction(async (tx) => {
      const row = await lockUser(tx, user.userId);
      if (!(await checkCurrentPassword(tx, row, input.current_password))) return false;

      const passwordHash = await argon2.hash(input.new_password, { type: argon2.argon2id });
      await tx.user.update({ where: { id: row.id, passwordHash: row.passwordHash }, data: { passwordHash } });
      await this.sessions.revokeOthers(user.userId, user.sessionId, tx);
      return true;
    });
    if (!changed) throw new UnauthorizedException('Current password is incorrect.');
  }

  /** Adds one try to the user's current 15-minute window (a new window if the old one ended) and returns the count. */
  private async countLoginTry(userId: string | null): Promise<number | undefined> {
    const [row] = await this.prisma.$queryRaw<{ tries: number }[]>`
      UPDATE "User" SET
        "loginFailCount" = CASE WHEN "loginFailWindowStart" > now() - ${PASSWORD_WINDOW_MINUTES} * interval '1 minute'
          THEN "loginFailCount" + 1 ELSE 1 END,
        "loginFailWindowStart" = CASE WHEN "loginFailWindowStart" > now() - ${PASSWORD_WINDOW_MINUTES} * interval '1 minute'
          THEN "loginFailWindowStart" ELSE now() END
      WHERE id = ${userId}
      RETURNING "loginFailCount" AS tries`;
    return row?.tries;
  }

  /** The token is returned here, once. It is never readable again (only its hash is stored). */
  private async issueSession(userId: string, merchantId: string, meta: SessionMeta) {
    const { token, expiresAt } = await this.sessions.create(userId, merchantId, meta);
    return { access_token: token, token_type: 'Bearer', expires_at: expiresAt.toISOString() };
  }
}
