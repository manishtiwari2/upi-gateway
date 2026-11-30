import {
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  UnauthorizedException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { Prisma, User } from '@prisma/client';
import type { TwoFactorChallengeInput, TwoFactorDisableInput } from '@upi/shared';
import { generateSecret, generateURI, verify } from 'otplib';
import { CredentialsCipher } from '../common/credentials-cipher.service';
import { randomReference, randomToken, sha256Hex } from '../common/crypto';
import { PrismaService } from '../prisma/prisma.service';
import type { AuthUser, SessionMeta } from './auth.types';
import { checkCurrentPassword, lockUser } from './current-password';
import { SessionService } from './session.service';

const ISSUER = 'SmartUPI';
const MINUTE_MS = 60 * 1000;
const CHALLENGE_TTL_MS = 5 * MINUTE_MS;
/** At most this many wrong codes per user in one window. */
export const MAX_WRONG_CODES = 5;
export const WRONG_CODE_WINDOW_MS = 15 * MINUTE_MS;
const RECOVERY_CODE_COUNT = 10;
/** Accept the previous and next 30 s code too, for clock drift. */
const CLOCK_TOLERANCE_SECONDS = 30;

const TOTP_RE = /^\d{6}$/;
const RECOVERY_RE = /^[A-HJ-NP-Z2-9]{10}$/; // the alphabet of randomReference: no 0, O, 1, I

type Outcome = 'ok' | 'wrong' | 'locked';

/** Thrown inside the attempt transaction when a parallel request already used the login challenge. */
class ChallengeAlreadySpent extends Error {}

/**
 * TOTP two-factor authentication.
 *
 * Every place that checks a code goes through `attempt`: it locks the user row, so parallel guesses are
 * counted one by one (5 wrong per 15 minutes), and it returns the result instead of throwing inside the
 * transaction, so a wrong attempt is saved rather than rolled back.
 */
@Injectable()
export class TwoFactorService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cipher: CredentialsCipher,
    private readonly sessions: SessionService,
  ) {}

  async status(userId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    const remaining = user.totpEnabledAt
      ? await this.prisma.recoveryCode.count({ where: { userId, usedAt: null } })
      : 0;
    return { enabled: user.totpEnabledAt !== null, recovery_codes_remaining: remaining };
  }

  /** Step 1: a new secret, kept as "pending" until a code from the app proves it was scanned. */
  async setup(actor: AuthUser) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: actor.userId } });
    if (user.totpEnabledAt) throw new ConflictException('Two-factor authentication is already on.');

    const secret = generateSecret();
    await this.prisma.user.update({
      where: { id: user.id },
      data: { totpPendingSecretEnc: this.cipher.encrypt(secret) },
    });
    return { secret, otpauth_uri: generateURI({ issuer: ISSUER, label: user.email, secret }) };
  }

  /** Step 2: confirm with a code. Returns the 10 recovery codes, once. Other devices are signed out. */
  async confirm(actor: AuthUser, code: string) {
    let codes: string[] = [];
    const result = await this.attempt(actor.userId, async (tx, user) => {
      if (user.totpEnabledAt) return 'conflict' as const;
      if (!user.totpPendingSecretEnc) return 'no_setup' as const;
      if (!(await this.checkTotp(tx, user, code, user.totpPendingSecretEnc))) return false;

      await tx.user.update({
        where: { id: user.id },
        data: { totpSecretEnc: user.totpPendingSecretEnc, totpPendingSecretEnc: null, totpEnabledAt: new Date() },
      });
      // All in this one transaction: 2FA is never on without recovery codes, and no old session outlives it.
      codes = await this.createRecoveryCodes(tx, user.id);
      await tx.session.updateMany({
        where: { id: actor.sessionId, userId: user.id },
        data: { twoFactorVerified: true },
      });
      // This session just proved a code. Every other session was opened without 2FA, so end them.
      await tx.session.updateMany({
        where: { userId: user.id, revokedAt: null, id: { not: actor.sessionId } },
        data: { revokedAt: new Date() },
      });
      return true;
    });

    if (result.value === 'conflict') throw new ConflictException('Two-factor authentication is already on.');
    if (result.value === 'no_setup') throw new UnprocessableEntityException('Start setup first.');
    this.throwIfNotOk(result.outcome);
    return { recovery_codes: codes };
  }

  /** Turning 2FA off needs the password AND a current code (or an unused recovery code). */
  async disable(actor: AuthUser, input: TwoFactorDisableInput): Promise<void> {
    const outcome = await this.prisma.$transaction(async (tx) => {
      const user = await lockUser(tx, actor.userId);
      if (!user.totpEnabledAt) throw new ConflictException('Two-factor authentication is not on.');
      if (!(await checkCurrentPassword(tx, user, input.password))) return 'bad_password' as const;

      const result = await this.checkCodeAttempt(tx, user, async () => {
        if (!user.totpSecretEnc || !(await this.checkSecondFactor(tx, user, input.code))) return false;
        await tx.user.update({
          where: { id: user.id, totpEnabledAt: user.totpEnabledAt },
          data: {
            totpSecretEnc: null,
            totpPendingSecretEnc: null,
            totpEnabledAt: null,
            totpLastStep: null,
          },
        });
        await tx.recoveryCode.deleteMany({ where: { userId: user.id } });
        return true;
      });
      return result.outcome;
    });
    if (outcome === 'bad_password') throw new UnauthorizedException('Password is incorrect.');
    this.throwIfNotOk(outcome);
  }

  /** Called by login after the password was right, for a user with 2FA on. */
  async createChallenge(userId: string) {
    const token = randomToken(32);
    const expiresAt = new Date(Date.now() + CHALLENGE_TTL_MS);
    await this.prisma.twoFactorChallenge.create({
      data: { userId, tokenHash: sha256Hex(token), expiresAt },
    });
    return { requires_two_factor: true as const, challenge_token: token, expires_at: expiresAt.toISOString() };
  }

  /** Exchanges a challenge + code for a session. */
  async completeChallenge(input: TwoFactorChallengeInput, meta: SessionMeta) {
    const tokenHash = sha256Hex(input.challenge_token);
    const challenge = await this.prisma.twoFactorChallenge.findUnique({ where: { tokenHash } });
    if (!challenge || challenge.usedAt || challenge.expiresAt <= new Date()) {
      throw new UnauthorizedException({
        statusCode: 401,
        error: 'Unauthorized',
        code: 'challenge_expired',
        message: 'This sign-in has expired. Please log in again.',
      });
    }

    let result: Awaited<ReturnType<typeof this.attempt>>;
    try {
      result = await this.attempt(challenge.userId, async (tx, user) => {
        if (!user.totpEnabledAt || !user.totpSecretEnc) return false;
        if (!(await this.checkSecondFactor(tx, user, input.code))) return false;
        // Spend the challenge in the same transaction. If another request got there first, undo everything this
        // request did (a recovery code it spent, a TOTP step it used) instead of keeping half of it.
        const spent = await tx.twoFactorChallenge.updateMany({
          where: { id: challenge.id, usedAt: null, expiresAt: { gt: new Date() } },
          data: { usedAt: new Date() },
        });
        if (spent.count !== 1) throw new ChallengeAlreadySpent();
        return true;
      });
    } catch (error) {
      if (error instanceof ChallengeAlreadySpent) throw new UnauthorizedException('Invalid code.');
      throw error;
    }
    if (result.outcome === 'locked') throw this.lockedError();
    if (result.outcome === 'wrong') throw new UnauthorizedException('Invalid code.');

    const membership = await this.prisma.membership.findFirst({
      where: { userId: challenge.userId },
      orderBy: { createdAt: 'asc' },
    });
    if (!membership) throw new UnauthorizedException('Invalid code.');
    const { token, expiresAt } = await this.sessions.create(challenge.userId, membership.merchantId, meta, true);
    return { access_token: token, token_type: 'Bearer', expires_at: expiresAt.toISOString() };
  }

  // ── internals ──────────────────────────────────────────────────────────────

  /**
   * Runs a code attempt in a transaction under the user row lock.
   */
  private async attempt<T extends string>(
    userId: string,
    check: (tx: Prisma.TransactionClient, user: User) => Promise<boolean | T>,
  ): Promise<{ outcome: Outcome; value?: T }> {
    return this.prisma.$transaction(async (tx) => {
      const user = await lockUser(tx, userId);
      return this.checkCodeAttempt(tx, user, () => check(tx, user));
    });
  }

  /** A code check for an already locked user. A string passes through without changing the wrong-code counter. */
  private async checkCodeAttempt<T extends string>(
    tx: Prisma.TransactionClient,
    user: User,
    check: () => Promise<boolean | T>,
  ): Promise<{ outcome: Outcome; value?: T }> {
    const now = Date.now();
    const windowOpen =
      user.totpFailWindowStart !== null && now - user.totpFailWindowStart.getTime() < WRONG_CODE_WINDOW_MS;
    const failures = windowOpen ? user.totpFailCount : 0;
    if (failures >= MAX_WRONG_CODES) return { outcome: 'locked' };

    const verdict = await check();
    if (typeof verdict === 'string') return { outcome: 'ok', value: verdict };
    if (verdict) {
      if (user.totpFailCount !== 0 || user.totpFailWindowStart !== null) {
        await tx.user.update({ where: { id: user.id }, data: { totpFailCount: 0, totpFailWindowStart: null } });
      }
      return { outcome: 'ok' };
    }

    await tx.user.update({
      where: { id: user.id },
      data: {
        totpFailCount: failures + 1,
        totpFailWindowStart: windowOpen ? user.totpFailWindowStart : new Date(now),
      },
    });
    return { outcome: 'wrong' };
  }

  /** For flows where a wrong code is a business-rule failure (422), not a failed sign-in (401). */
  private throwIfNotOk(outcome: Outcome): void {
    if (outcome === 'locked') throw this.lockedError();
    if (outcome === 'wrong') throw new UnprocessableEntityException('Invalid code.');
  }

  private lockedError(): HttpException {
    return new HttpException('Too many wrong codes. Try again in 15 minutes.', HttpStatus.TOO_MANY_REQUESTS);
  }

  /** A 6-digit code from the app, or an unused recovery code. Spends whichever matched. */
  private async checkSecondFactor(tx: Prisma.TransactionClient, user: User, code: string): Promise<boolean> {
    if (TOTP_RE.test(code)) {
      return user.totpSecretEnc ? this.checkTotp(tx, user, code, user.totpSecretEnc) : false;
    }
    const normalised = code.toUpperCase().replace(/[\s-]/g, '');
    if (!RECOVERY_RE.test(normalised)) return false;
    // One conditional UPDATE: of two parallel uses of the same code, exactly one matches.
    const { count } = await tx.recoveryCode.updateMany({
      where: { userId: user.id, codeHash: sha256Hex(normalised), usedAt: null },
      data: { usedAt: new Date() },
    });
    return count === 1;
  }

  /** Checks the code against a secret and remembers its time step, so the same code cannot be used twice. */
  private async checkTotp(tx: Prisma.TransactionClient, user: User, code: string, secretEnc: string): Promise<boolean> {
    if (!TOTP_RE.test(code)) return false;
    const result = await verify({
      secret: this.cipher.decrypt<string>(secretEnc),
      token: code,
      epochTolerance: CLOCK_TOLERANCE_SECONDS,
      afterTimeStep: user.totpLastStep ?? undefined,
    });
    // The library's result type is a union with its counter-based (HOTP) variant; only TOTP carries a time step.
    if (!result.valid || !('timeStep' in result)) return false;
    await tx.user.update({ where: { id: user.id }, data: { totpLastStep: result.timeStep } });
    return true;
  }

  private async createRecoveryCodes(tx: Prisma.TransactionClient, userId: string): Promise<string[]> {
    const codes = Array.from({ length: RECOVERY_CODE_COUNT }, () => randomReference(10));
    await tx.recoveryCode.deleteMany({ where: { userId } });
    await tx.recoveryCode.createMany({ data: codes.map((code) => ({ userId, codeHash: sha256Hex(code) })) });
    return codes.map((code) => `${code.slice(0, 5)}-${code.slice(5)}`);
  }
}
