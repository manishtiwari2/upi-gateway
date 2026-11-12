import { Body, Controller, Get, Ip, Param, Post, Res, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { createRefundSchema, type CreateRefundInput } from '@upi/shared';
import type { Response } from 'express';
import type { AuthUser } from '../auth/auth.types';
import { CurrentUser, Roles, RolesGuard } from '../auth/decorators';
import { SessionAuthGuard } from '../auth/session-auth.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { toRefundResponse } from './refund.mapper';
import { RefundsService, type RefundCaller } from './refunds.service';

/**
 * Refunds from the dashboard. It is the same service as the API-key route, so the idempotency, the amount cap
 * under the order lock and the provider rules are not copied: only who is asking differs. Owners only.
 * Refunds exist for live gateway orders, so the scope is always live.
 */
@Controller('merchant/orders/:orderNo/refunds')
@UseGuards(SessionAuthGuard, RolesGuard)
export class MerchantRefundsController {
  constructor(private readonly refunds: RefundsService) {}

  private caller(user: AuthUser): RefundCaller {
    return {
      scope: { merchantId: user.merchantId, environment: 'LIVE' },
      actor: { actorId: user.userId, actorEmail: user.email },
    };
  }

  /** 201 for a new refund; 200 with `Idempotent-Replayed: true` when this client_refund_id was already used. */
  @Post()
  @Roles('OWNER')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async create(
    @CurrentUser() user: AuthUser,
    @Param('orderNo') orderNo: string,
    @Body(new ZodValidationPipe(createRefundSchema)) body: CreateRefundInput,
    @Ip() ip: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { refund, replayed } = await this.refunds.create(this.caller(user), orderNo, body, ip);
    res.status(replayed ? 200 : 201);
    if (replayed) res.setHeader('Idempotent-Replayed', 'true');
    return toRefundResponse(refund);
  }

  /** Any role that can see the order can see its refunds. */
  @Get()
  async list(@CurrentUser() user: AuthUser, @Param('orderNo') orderNo: string) {
    const refunds = await this.refunds.list(this.caller(user).scope, orderNo);
    return { data: refunds.map(toRefundResponse) };
  }
}
