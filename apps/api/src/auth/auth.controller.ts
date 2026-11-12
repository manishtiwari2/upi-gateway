import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Ip,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  changePasswordSchema,
  forgotPasswordSchema,
  loginSchema,
  resetPasswordSchema,
  signupSchema,
  switchMerchantSchema,
  updateProfileSchema,
  verifyEmailSchema,
  type ChangePasswordInput,
  type ForgotPasswordInput,
  type LoginInput,
  type ResetPasswordInput,
  type SignupInput,
  type SwitchMerchantInput,
  type UpdateProfileInput,
  type VerifyEmailInput,
} from '@upi/shared';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { PrismaService } from '../prisma/prisma.service';
import { AccountEmailService } from './account-email.service';
import { AuthService } from './auth.service';
import type { AuthUser } from './auth.types';
import { CurrentUser } from './decorators';
import { SessionAuthGuard } from './session-auth.guard';
import { SessionService } from './session.service';

const AUTH_LIMIT = { default: { limit: 10, ttl: 60_000 } };

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly sessions: SessionService,
    private readonly accountEmail: AccountEmailService,
    private readonly prisma: PrismaService,
  ) {}

  @Post('signup')
  @Throttle(AUTH_LIMIT)
  signup(
    @Body(new ZodValidationPipe(signupSchema)) body: SignupInput,
    @Ip() ip: string,
    @Headers('user-agent') userAgent?: string,
  ) {
    return this.auth.signup(body, { ip, userAgent });
  }

  @Post('login')
  @HttpCode(200)
  @Throttle(AUTH_LIMIT)
  login(
    @Body(new ZodValidationPipe(loginSchema)) body: LoginInput,
    @Ip() ip: string,
    @Headers('user-agent') userAgent?: string,
  ) {
    return this.auth.login(body, { ip, userAgent });
  }

  @Get('me')
  @UseGuards(SessionAuthGuard)
  async me(@CurrentUser() user: AuthUser) {
    const account = await this.prisma.user.findUniqueOrThrow({
      where: { id: user.userId },
      include: { memberships: { include: { merchant: true }, orderBy: { createdAt: 'asc' } } },
    });
    const active = account.memberships.find((m) => m.merchantId === user.merchantId);
    return {
      user: {
        id: account.id,
        name: account.name,
        email: account.email,
        is_admin: account.isAdmin,
        email_verified: account.emailVerified !== null,
        two_factor_enabled: account.totpEnabledAt !== null,
        role: user.role.toLowerCase(),
      },
      merchant: active
        ? { id: active.merchant.id, name: active.merchant.name, status: active.merchant.status.toLowerCase() }
        : null,
      memberships: account.memberships.map((m) => ({
        merchant_id: m.merchantId,
        merchant_name: m.merchant.name,
        merchant_status: m.merchant.status.toLowerCase(),
        role: m.role.toLowerCase(),
        active: m.merchantId === user.merchantId,
      })),
      session: { id: user.sessionId, two_factor_verified: user.twoFactorVerified },
    };
  }

  @Post('logout')
  @HttpCode(204)
  @UseGuards(SessionAuthGuard)
  logout(@CurrentUser() user: AuthUser) {
    return this.sessions.revoke(user.userId, user.sessionId);
  }

  @Post('logout-others')
  @HttpCode(200)
  @UseGuards(SessionAuthGuard)
  async logoutOthers(@CurrentUser() user: AuthUser) {
    return { revoked: await this.sessions.revokeOthers(user.userId, user.sessionId) };
  }

  @Get('sessions')
  @UseGuards(SessionAuthGuard)
  async listSessions(@CurrentUser() user: AuthUser) {
    return { data: await this.sessions.list(user.userId, user.sessionId) };
  }

  @Delete('sessions/:id')
  @HttpCode(204)
  @UseGuards(SessionAuthGuard)
  revokeSession(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.sessions.revoke(user.userId, id);
  }

  @Patch('profile')
  @UseGuards(SessionAuthGuard)
  updateProfile(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(updateProfileSchema)) body: UpdateProfileInput,
  ) {
    return this.auth.updateProfile(user, body);
  }

  @Post('change-password')
  @HttpCode(204)
  @Throttle(AUTH_LIMIT)
  @UseGuards(SessionAuthGuard)
  changePassword(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(changePasswordSchema)) body: ChangePasswordInput,
  ) {
    return this.auth.changePassword(user, body);
  }

  /** Opened from the link in the email. The web page asks for a click first, so mail scanners cannot spend the token. */
  @Post('verify-email')
  @HttpCode(204)
  @Throttle(AUTH_LIMIT)
  verifyEmail(@Body(new ZodValidationPipe(verifyEmailSchema)) body: VerifyEmailInput) {
    return this.accountEmail.verifyEmail(body.token);
  }

  @Post('resend-verification')
  @HttpCode(204)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @UseGuards(SessionAuthGuard)
  resendVerification(@CurrentUser() user: AuthUser) {
    return this.accountEmail.resendVerification(user);
  }

  /** Always 204, whether or not the email has an account. */
  @Post('forgot-password')
  @HttpCode(204)
  @Throttle(AUTH_LIMIT)
  forgotPassword(@Body(new ZodValidationPipe(forgotPasswordSchema)) body: ForgotPasswordInput) {
    return this.accountEmail.forgotPassword(body.email);
  }

  @Post('reset-password')
  @HttpCode(204)
  @Throttle(AUTH_LIMIT)
  resetPassword(@Body(new ZodValidationPipe(resetPasswordSchema)) body: ResetPasswordInput) {
    return this.accountEmail.resetPassword(body);
  }

  @Post('switch-merchant')
  @HttpCode(200)
  @UseGuards(SessionAuthGuard)
  async switchMerchant(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(switchMerchantSchema)) body: SwitchMerchantInput,
  ) {
    const membership = await this.sessions.switchMerchant(user, body.merchant_id);
    return {
      merchant: {
        id: membership.merchant.id,
        name: membership.merchant.name,
        status: membership.merchant.status.toLowerCase(),
      },
      role: membership.role.toLowerCase(),
    };
  }
}
