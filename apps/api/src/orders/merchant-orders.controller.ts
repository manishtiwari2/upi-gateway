import { Body, Controller, Get, HttpCode, Ip, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  approveUtrSchema,
  environmentQuerySchema,
  merchantOrdersQuerySchema,
  type EnvironmentQuery,
  rejectUtrSchema,
  type ApproveUtrInput,
  type MerchantOrdersQuery,
  type RejectUtrInput,
} from '@upi/shared';
import type { AuthUser } from '../auth/auth.types';
import { CurrentUser, Roles, RolesGuard } from '../auth/decorators';
import { SessionAuthGuard } from '../auth/session-auth.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { toOrderResponse } from './order.mapper';
import { OrderTimelineService } from './order-timeline.service';
import { OrdersService, type OrderScope } from './orders.service';
import { UtrReviewService } from './utr-review.service';

/** Orders as seen from the merchant dashboard (session auth, not API keys). */
@Controller('merchant/orders')
@UseGuards(SessionAuthGuard, RolesGuard)
export class MerchantOrdersController {
  private readonly publicWebUrl: string;

  constructor(
    private readonly orders: OrdersService,
    private readonly utrReview: UtrReviewService,
    private readonly timeline: OrderTimelineService,
    config: ConfigService,
  ) {
    this.publicWebUrl = config.get<string>('PUBLIC_WEB_URL') ?? 'http://localhost:3000';
  }

  @Get()
  async list(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(merchantOrdersQuerySchema)) query: MerchantOrdersQuery,
  ) {
    const scope: OrderScope = {
      merchantId: user.merchantId,
      environment: query.environment === 'live' ? 'LIVE' : 'SANDBOX',
    };
    const { orders, nextCursor } = await this.orders.list(scope, query);
    return {
      data: orders.map((order) => toOrderResponse(order, this.publicWebUrl)),
      next_cursor: nextCursor,
    };
  }

  /** Looks in the live environment unless `?environment=sandbox` is given. */
  @Get(':orderNo')
  async show(
    @CurrentUser() user: AuthUser,
    @Param('orderNo') orderNo: string,
    @Query(new ZodValidationPipe(environmentQuerySchema)) query: EnvironmentQuery,
  ) {
    return toOrderResponse(await this.orders.find(scopeFor(user, query), orderNo), this.publicWebUrl);
  }

  @Get(':orderNo/timeline')
  async showTimeline(
    @CurrentUser() user: AuthUser,
    @Param('orderNo') orderNo: string,
    @Query(new ZodValidationPipe(environmentQuerySchema)) query: EnvironmentQuery,
  ) {
    const events = await this.timeline.timeline(scopeFor(user, query), orderNo);
    return { data: events.map((e) => ({ at: e.at, kind: e.kind, title: e.title, detail: e.detail })) };
  }

  @Post(':orderNo/approve-utr')
  @HttpCode(200)
  @Roles('OWNER', 'SUPPORT')
  async approveUtr(
    @CurrentUser() user: AuthUser,
    @Param('orderNo') orderNo: string,
    @Body(new ZodValidationPipe(approveUtrSchema)) body: ApproveUtrInput,
    @Ip() ip: string,
  ) {
    const order = await this.utrReview.approve(liveScope(user), orderNo, body, user, ip);
    return toOrderResponse(order, this.publicWebUrl);
  }

  @Post(':orderNo/reject-utr')
  @HttpCode(200)
  @Roles('OWNER', 'SUPPORT')
  async rejectUtr(
    @CurrentUser() user: AuthUser,
    @Param('orderNo') orderNo: string,
    @Body(new ZodValidationPipe(rejectUtrSchema)) body: RejectUtrInput,
    @Ip() ip: string,
  ) {
    const order = await this.utrReview.reject(liveScope(user), orderNo, body.reason, user, ip);
    return toOrderResponse(order, this.publicWebUrl);
  }
}

function scopeFor(user: AuthUser, query: EnvironmentQuery): OrderScope {
  return { merchantId: user.merchantId, environment: query.environment === 'live' ? 'LIVE' : 'SANDBOX' };
}

/** UTR review only exists for live manual-UPI orders. */
function liveScope(user: AuthUser): OrderScope {
  return { merchantId: user.merchantId, environment: 'LIVE' };
}
