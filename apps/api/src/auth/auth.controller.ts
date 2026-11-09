import { Body, Controller, Get, HttpCode, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  loginSchema,
  signupSchema,
  type LoginInput,
  type SignupInput,
} from '@upi/shared';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { PrismaService } from '../prisma/prisma.service';
import { AuthService } from './auth.service';
import type { AuthUser } from './auth.types';
import { CurrentUser } from './decorators';
import { JwtAuthGuard } from './jwt-auth.guard';

const AUTH_LIMIT = { default: { limit: 10, ttl: 60_000 } };

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly prisma: PrismaService,
  ) {}

  @Post('signup')
  @Throttle(AUTH_LIMIT)
  signup(@Body(new ZodValidationPipe(signupSchema)) body: SignupInput) {
    return this.auth.signup(body);
  }

  @Post('login')
  @HttpCode(200)
  @Throttle(AUTH_LIMIT)
  login(@Body(new ZodValidationPipe(loginSchema)) body: LoginInput) {
    return this.auth.login(body);
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  async me(@CurrentUser() user: AuthUser) {
    const merchant = await this.prisma.merchant.findUniqueOrThrow({
      where: { id: user.merchantId },
    });
    return {
      user: { id: user.userId, email: user.email, is_admin: user.isAdmin, role: user.role.toLowerCase() },
      merchant: { id: merchant.id, name: merchant.name, status: merchant.status.toLowerCase() },
    };
  }
}
