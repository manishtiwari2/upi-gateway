import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { listWebhookEventsQuerySchema, type ListWebhookEventsQuery } from '@upi/shared';
import type { AuthUser } from '../auth/auth.types';
import { CurrentUser, Roles, RolesGuard } from '../auth/decorators';
import { SessionAuthGuard } from '../auth/session-auth.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { WebhookLogService } from './webhook-log.service';

/** Delivery log: what was sent to which endpoint, every attempt, and manual resend. */
@Controller('merchant/webhook-events')
@UseGuards(SessionAuthGuard, RolesGuard)
@Roles('OWNER', 'DEVELOPER')
export class WebhookEventsController {
  constructor(private readonly log: WebhookLogService) {}

  @Get()
  list(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(listWebhookEventsQuerySchema)) query: ListWebhookEventsQuery,
  ) {
    return this.log.list(user.merchantId, query);
  }

  @Get(':id')
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.log.get(user.merchantId, id);
  }

  @Post(':id/resend')
  @HttpCode(200)
  resend(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    return this.log.resend(user, id, req.ip);
  }
}
