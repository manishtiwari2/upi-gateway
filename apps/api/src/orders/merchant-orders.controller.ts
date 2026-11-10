import { Body, Controller, Get, HttpCode, Ip, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  approveUtrSchema,
  merchantOrdersQuerySchema,
  rejectUtrSchema,
  type ApproveUtrInput,
  type MerchantOrdersQuery,
  type RejectUtrInput,
} from '@upi/shared';
import type { AuthUser } from '../auth/auth.types';
import { CurrentUser, Roles, RolesGuard } from '../auth/decorators';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { toOrderResponse } from './order.mapper';
import { OrdersService, type OrderScope } from './orders.service';
import { UtrReviewService } from './utr-review.service';

/** Orders as seen from the merchant dashboard (JWT auth, not API keys). */
@Controller('merchant/orders')
@UseGuards(JwtAuthGuard, RolesGuard)
export class MerchantOrdersController {
  private readonly publicWebUrl: string;

  constructor(
    private readonly orders: OrdersService,
    private readonly utrReview: UtrReviewService,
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

  @Get(':orderNo')
  async show(@CurrentUser() user: AuthUser, @Param('orderNo') orderNo: string) {
    return toOrderResponse(await this.orders.find(liveScope(user), orderNo), this.publicWebUrl);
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

/** UTR review only exists for live manual-UPI orders. */
function liveScope(user: AuthUser): OrderScope {
  return { merchantId: user.merchantId, environment: 'LIVE' };
}
