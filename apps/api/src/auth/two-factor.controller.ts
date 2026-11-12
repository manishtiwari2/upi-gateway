import { Body, Controller, Get, Headers, HttpCode, Ip, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  twoFactorChallengeSchema,
  twoFactorConfirmSchema,
  twoFactorDisableSchema,
  type TwoFactorChallengeInput,
  type TwoFactorConfirmInput,
  type TwoFactorDisableInput,
} from '@upi/shared';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import type { AuthUser } from './auth.types';
import { CurrentUser } from './decorators';
import { SessionAuthGuard } from './session-auth.guard';
import { TwoFactorService } from './two-factor.service';

const LIMIT = { default: { limit: 10, ttl: 60_000 } };

@Controller('auth/2fa')
export class TwoFactorController {
  constructor(private readonly twoFactor: TwoFactorService) {}

  @Get()
  @UseGuards(SessionAuthGuard)
  status(@CurrentUser() user: AuthUser) {
    return this.twoFactor.status(user.userId);
  }

  /** Returns the secret and `otpauth://` URI once, for the QR code. Nothing is on until /confirm. */
  @Post('setup')
  @HttpCode(200)
  @Throttle(LIMIT)
  @UseGuards(SessionAuthGuard)
  setup(@CurrentUser() user: AuthUser) {
    return this.twoFactor.setup(user);
  }

  /** Returns the 10 recovery codes. This is the only time they are shown. */
  @Post('confirm')
  @HttpCode(200)
  @Throttle(LIMIT)
  @UseGuards(SessionAuthGuard)
  confirm(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(twoFactorConfirmSchema)) body: TwoFactorConfirmInput,
  ) {
    return this.twoFactor.confirm(user, body.code);
  }

  @Post('disable')
  @HttpCode(204)
  @Throttle(LIMIT)
  @UseGuards(SessionAuthGuard)
  disable(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(twoFactorDisableSchema)) body: TwoFactorDisableInput,
  ) {
    return this.twoFactor.disable(user, body);
  }

  /** Second step of login: the challenge from /auth/login plus a code gives a session. */
  @Post('challenge')
  @HttpCode(200)
  @Throttle(LIMIT)
  challenge(
    @Body(new ZodValidationPipe(twoFactorChallengeSchema)) body: TwoFactorChallengeInput,
    @Ip() ip: string,
    @Headers('user-agent') userAgent?: string,
  ) {
    return this.twoFactor.completeChallenge(body, { ip, userAgent });
  }
}
