import { ConflictException, Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { LoginInput, SignupInput } from '@upi/shared';
import * as argon2 from 'argon2';
import { isUniqueViolation } from '../common/prisma-errors';
import { PrismaService } from '../prisma/prisma.service';
import type { JwtPayload } from './auth.types';

@Injectable()
export class AuthService {
  // Hash of a random string; verified against when the email is unknown so
  // login takes the same time whether or not the account exists.
  private readonly dummyHash = argon2.hash('timing-equaliser-' + Math.random());

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
  ) {}

  async signup(input: SignupInput) {
    const passwordHash = await argon2.hash(input.password, { type: argon2.argon2id });

    try {
      const user = await this.prisma.$transaction(async (tx) => {
        const merchant = await tx.merchant.create({ data: { name: input.business_name } });
        return tx.user.create({
          data: {
            email: input.email,
            name: input.name,
            passwordHash,
            memberships: { create: { merchantId: merchant.id, role: 'OWNER' } },
          },
        });
      });
      return this.issueToken(user.id);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException('An account with this email already exists.');
      }
      throw error;
    }
  }

  async login(input: LoginInput) {
    const user = await this.prisma.user.findUnique({ where: { email: input.email } });
    const valid = user
      ? await argon2.verify(user.passwordHash, input.password)
      : (await argon2.verify(await this.dummyHash, input.password), false);

    if (!user || !valid) {
      throw new UnauthorizedException('Invalid email or password.');
    }
    return this.issueToken(user.id);
  }

  private async issueToken(userId: string) {
    const expiresIn = Number(this.config.get('JWT_TTL_SECONDS') ?? 3600);
    const payload: JwtPayload = { sub: userId };
    const accessToken = await this.jwt.signAsync(payload, { expiresIn });
    return { access_token: accessToken, token_type: 'Bearer', expires_in: expiresIn };
  }
}
