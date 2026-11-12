import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Ip,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { changeRoleSchema, inviteMemberSchema, type ChangeRoleInput, type InviteMemberInput } from '@upi/shared';
import type { AuthUser } from '../auth/auth.types';
import { CurrentUser, Roles, RolesGuard } from '../auth/decorators';
import { SessionAuthGuard } from '../auth/session-auth.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { TeamService } from './team.service';

/** Team management. Owners only, except `leave`, which any member can do. */
@Controller('merchant/team')
@UseGuards(SessionAuthGuard, RolesGuard)
export class TeamController {
  constructor(private readonly team: TeamService) {}

  @Get('members')
  @Roles('OWNER')
  async members(@CurrentUser() user: AuthUser) {
    return { data: await this.team.members(user) };
  }

  @Get('invites')
  @Roles('OWNER')
  async invites(@CurrentUser() user: AuthUser) {
    return { data: await this.team.invites(user) };
  }

  @Post('invites')
  @Roles('OWNER')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  invite(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(inviteMemberSchema)) body: InviteMemberInput,
    @Ip() ip: string,
  ) {
    return this.team.invite(user, body, ip);
  }

  @Delete('invites/:id')
  @HttpCode(204)
  @Roles('OWNER')
  revokeInvite(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Ip() ip: string) {
    return this.team.revokeInvite(user, id, ip);
  }

  @Patch('members/:userId')
  @Roles('OWNER')
  changeRole(
    @CurrentUser() user: AuthUser,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body(new ZodValidationPipe(changeRoleSchema)) body: ChangeRoleInput,
    @Ip() ip: string,
  ) {
    return this.team.changeRole(user, userId, body.role, ip);
  }

  @Delete('members/:userId')
  @HttpCode(204)
  @Roles('OWNER')
  removeMember(@CurrentUser() user: AuthUser, @Param('userId', ParseUUIDPipe) userId: string, @Ip() ip: string) {
    return this.team.removeMember(user, userId, ip);
  }

  /** Any role may leave. The last owner may not. */
  @Post('leave')
  @HttpCode(204)
  leave(@CurrentUser() user: AuthUser, @Ip() ip: string) {
    return this.team.leave(user, ip);
  }
}
