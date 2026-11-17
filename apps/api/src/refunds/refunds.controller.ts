import {
  Body,
  Controller,
  createParamDecorator,
  ExecutionContext,
  Get,
  Ip,
  Param,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { createRefundSchema, type CreateRefundInput } from '@upi/shared';
import type { Request, Response } from 'express';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { ApiKeyGuard, type ApiClient } from '../orders/api-key.guard';
import { ApiKeyRateLimitGuard } from '../rate-limit/api-key-rate-limit.guard';
import { scopeOf } from '../orders/orders.service';
import { toRefundResponse } from './refund.mapper';
import { callerFromApiClient, RefundsService } from './refunds.service';

const Client = createParamDecorator(
  (_data: unknown, context: ExecutionContext): ApiClient =>
    context.switchToHttp().getRequest<Request & { apiClient: ApiClient }>().apiClient,
);

/** Refunds through the merchant API (API key auth). The service holds the rules; this stays thin. */
@Controller()
// Order matters: the rate limit reads the client that ApiKeyGuard sets.
@UseGuards(ApiKeyGuard, ApiKeyRateLimitGuard)
export class RefundsController {
  constructor(private readonly refunds: RefundsService) {}

  /** 201 for a new refund; 200 with `Idempotent-Replayed: true` when this client_refund_id was already used. */
  @Post('orders/:ref/refunds')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async create(
    @Client() client: ApiClient,
    @Param('ref') ref: string,
    @Body(new ZodValidationPipe(createRefundSchema)) body: CreateRefundInput,
    @Ip() ip: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { refund, replayed } = await this.refunds.create(callerFromApiClient(client), ref, body, ip);
    res.status(replayed ? 200 : 201);
    if (replayed) res.setHeader('Idempotent-Replayed', 'true');
    return toRefundResponse(refund);
  }

  @Get('orders/:ref/refunds')
  async list(@Client() client: ApiClient, @Param('ref') ref: string) {
    const refunds = await this.refunds.list(scopeOf(client), ref);
    return { data: refunds.map(toRefundResponse) };
  }

  @Get('refunds/:id')
  async show(@Client() client: ApiClient, @Param('id') id: string) {
    return toRefundResponse(await this.refunds.find(scopeOf(client), id));
  }
}
