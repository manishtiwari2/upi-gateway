import { BadRequestException, HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EmailTokenPurpose } from '@prisma/client';
import type { ResetPasswordInput } from '@upi/shared';
import * as argon2 from 'argon2';
import { EmailService, type OutgoingEmail } from '../email/email.service';
import { passwordResetEmail, verificationEmail } from '../email/email.templates';
import { PrismaService } from '../prisma/prisma.service';
import type { AuthUser } from './auth.types';
import { CLEAR_PASSWORD_CHECK_FAILURES } from './current-password';
import { EmailTokensService } from './email-tokens.service';

/** At most one email of each kind per user per minute. */
const RESEND_GAP_MS = 60 * 1000;
const INVALID_LINK = 'This link is invalid or has expired.';

/** Email verification and password reset. */
@Injectable()
export class AccountEmailService {
  private readonly logger = new Logger(AccountEmailService.name);
  private readonly webUrl: string;
  // Hash used to keep reset-password work similar for every token, valid or not.
  private readonly dummyHash = argon2.hash('reset-timing-equaliser-' + Math.random(), { type: argon2.argon2id });

  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: EmailTokensService,
    private readonly email: EmailService,
    config: ConfigService,
  ) {
    this.webUrl = (config.get<string>('PUBLIC_WEB_URL') ?? 'http://localhost:3000').replace(/\/$/, '');
  }

  /** Sends the verification link. Used right after signup; a mail outage must not fail signup. */
  async sendVerification(userId: string): Promise<void> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user || user.emailVerified) return;
    const token = await this.tokens.issue(user.id, 'EMAIL_VERIFY');
    await this.email.send(
      verificationEmail(user.email, user.name, `${this.webUrl}/verify-email?token=${encodeURIComponent(token)}`),
    );
  }

  /** Resend for a signed-in user. 429 if one was sent less than a minute ago. */
  async resendVerification(actor: AuthUser): Promise<void> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: actor.userId } });
    if (user.emailVerified) return;
    await this.assertGap(user.id, 'EMAIL_VERIFY');
    await this.sendVerification(user.id);
  }

  /** Confirms the address. Returns nothing about the account; a bad, used or expired link is one generic 400. */
  async verifyEmail(token: string): Promise<void> {
    const ok = await this.prisma.$transaction(async (tx) => {
      const userId = await this.tokens.consume(token, 'EMAIL_VERIFY', tx);
      if (!userId) return false;
      await tx.user.updateMany({ where: { id: userId, emailVerified: null }, data: { emailVerified: new Date() } });
      return true;
    });
    if (!ok) throw new BadRequestException(INVALID_LINK);
  }

  /**
   * Always succeeds the same way, whether or not the email has an account. The email is sent in the
   * background so the response time does not tell the two cases apart.
   */
  async forgotPassword(emailAddress: string): Promise<void> {
    const user = await this.prisma.user.findUnique({ where: { email: emailAddress } });
    if (!user) return;

    const last = await this.tokens.lastIssuedAt(user.id, 'PASSWORD_RESET');
    if (last && Date.now() - last.getTime() < RESEND_GAP_MS) return; // silently: no mail bombing, no hint

    const token = await this.tokens.issue(user.id, 'PASSWORD_RESET');
    const message: OutgoingEmail = passwordResetEmail(
      user.email,
      user.name,
      `${this.webUrl}/reset-password?token=${encodeURIComponent(token)}`,
    );
    void this.email.send(message).catch(() => this.logger.error('Password reset email failed.'));
  }

  /** Sets a new password, ends every session, and (since the link proves the inbox) confirms the email. */
  async resetPassword(input: ResetPasswordInput): Promise<void> {
    const passwordHash = await argon2.hash(input.new_password, { type: argon2.argon2id });
    const ok = await this.prisma.$transaction(async (tx) => {
      const userId = await this.tokens.consume(input.token, 'PASSWORD_RESET', tx);
      if (!userId) return false;
      const now = new Date();
      // A password reset clears both password-check windows.
      await tx.user.update({
        where: { id: userId },
        data: { passwordHash, loginFailCount: 0, loginFailWindowStart: null, ...CLEAR_PASSWORD_CHECK_FAILURES },
      });
      await tx.user.updateMany({ where: { id: userId, emailVerified: null }, data: { emailVerified: now } });
      await tx.session.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: now } });
      await tx.emailToken.updateMany({ where: { userId, usedAt: null }, data: { usedAt: now } });
      return true;
    });
    if (!ok) {
      await argon2.verify(await this.dummyHash, input.new_password).catch(() => false);
      throw new BadRequestException(INVALID_LINK);
    }
  }

  private async assertGap(userId: string, purpose: EmailTokenPurpose): Promise<void> {
    const last = await this.tokens.lastIssuedAt(userId, purpose);
    if (last && Date.now() - last.getTime() < RESEND_GAP_MS) {
      throw new HttpException('Please wait a minute before asking for another email.', HttpStatus.TOO_MANY_REQUESTS);
    }
  }
}
