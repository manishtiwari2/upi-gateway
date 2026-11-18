import {
  Body,
  Controller,
  createParamDecorator,
  ExecutionContext,
  Get,
  Headers,
  HttpCode,
  Param,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createOrderSchema, listOrdersQuerySchema, type CreateOrderInput, type ListOrdersQuery } from '@upi/shared';
import type { Request, Response } from 'express';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { ApiKeyGuard, type ApiClient } from './api-key.guard';
import { ApiKeyRateLimitGuard } from '../rate-limit/api-key-rate-limit.guard';
import { IdempotencyService } from './idempotency.service';
import { toOrderResponse } from './order.mapper';
import { OrdersService, scopeOf } from './orders.service';

const Client = createParamDecorator(
  (_data: unknown, context: ExecutionContext): ApiClient =>
    context.switchToHttp().getRequest<Request & { apiClient: ApiClient }>().apiClient,
);

@Controller('orders')
// Order matters: the rate limit reads the client that ApiKeyGuard sets.
@UseGuards(ApiKeyGuard, ApiKeyRateLimitGuard)
export class OrdersController {
  private readonly publicWebUrl: string;

  constructor(
    private readonly orders: OrdersService,
    private readonly idempotency: IdempotencyService,
    config: ConfigService,
  ) {
    this.publicWebUrl = config.get<string>('PUBLIC_WEB_URL') ?? 'http://localhost:3000';
  }

  @Post()
  @HttpCode(201)
  async create(
    @Client() client: ApiClient,
    @Body(new ZodValidationPipe(createOrderSchema)) body: CreateOrderInput,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    if (idempotencyKey === undefined) {
      return toOrderResponse(await this.orders.create(client, body), this.publicWebUrl);
    }

    const start = await this.idempotency.begin(client.merchant.id, client.environment, idempotencyKey, body);
    if (start.kind === 'replay') {
      res.status(start.statusCode).setHeader('Idempotent-Replayed', 'true');
      return start.body;
    }

    let response: ReturnType<typeof toOrderResponse>;
    try {
      response = toOrderResponse(await this.orders.create(client, body), this.publicWebUrl);
    } catch (error) {
      await this.idempotency.release(start.recordId);
      throw error;
    }
    // The order exists now: keep the key even if saving the response fails, so a retry cannot create a second order.
    await this.idempotency.complete(start.recordId, 201, response);
    return response;
  }

  @Get()
  async list(@Client() client: ApiClient, @Query(new ZodValidationPipe(listOrdersQuerySchema)) query: ListOrdersQuery) {
    const { orders, nextCursor } = await this.orders.list(scopeOf(client), query);
    return {
      data: orders.map((order) => toOrderResponse(order, this.publicWebUrl)),
      next_cursor: nextCursor,
    };
  }

  @Get(':ref')
  async show(@Client() client: ApiClient, @Param('ref') ref: string) {
    return toOrderResponse(await this.orders.find(scopeOf(client), ref), this.publicWebUrl);
  }

  @Post(':ref/cancel')
  @HttpCode(200)
  async cancel(@Client() client: ApiClient, @Param('ref') ref: string) {
    return toOrderResponse(await this.orders.cancel(scopeOf(client), ref), this.publicWebUrl);
  }
}
