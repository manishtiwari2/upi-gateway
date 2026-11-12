import { Body, Controller, Get, Headers, HttpCode, Ip, Param, Post, UnauthorizedException } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { acceptInviteSchema, type AcceptInviteInput } from '@upi/shared';
import type { AuthUser } from '../auth/auth.types';
import { SessionService } from '../auth/session.service';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { TeamService } from './team.service';

const LIMIT = { default: { limit: 10, ttl: 60_000 } };

/** Invite links. Public: the link token is the credential. */
@Controller('auth/invites')
export class InvitesController {
  constructor(
    private readonly team: TeamService,
    private readonly sessions: SessionService,
  ) {}

  @Get(':token')
  @Throttle(LIMIT)
  preview(@Param('token') token: string) {
    return this.team.previewInvite(token);
  }

  /**
   * With a session token the caller joins as that user (their email must match the invite).
   * Without one, a person who has no account yet creates it here and gets a session.
   */
  @Post('accept')
  @HttpCode(200)
  @Throttle(LIMIT)
  async accept(
    @Body(new ZodValidationPipe(acceptInviteSchema)) body: AcceptInviteInput,
    @Ip() ip: string,
    @Headers('authorization') authorization?: string,
    @Headers('user-agent') userAgent?: string,
  ) {
    let signedIn: AuthUser | null = null;
    if (authorization) {
      const [scheme, token] = authorization.split(' ');
      signedIn = scheme === 'Bearer' && token ? await this.sessions.resolve(token) : null;
      if (!signedIn) throw new UnauthorizedException(); // a bad token is an error, not "anonymous"
    }
    return this.team.acceptInvite(body, signedIn, { ip, userAgent });
  }
}
