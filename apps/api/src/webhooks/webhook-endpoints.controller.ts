import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import {
  createWebhookEndpointSchema,
  updateWebhookEndpointSchema,
  type CreateWebhookEndpointInput,
  type UpdateWebhookEndpointInput,
} from '@upi/shared';
import { z } from 'zod';
import type { AuthUser } from '../auth/auth.types';
import { CurrentUser, Roles, RolesGuard } from '../auth/decorators';
import { SessionAuthGuard } from '../auth/session-auth.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { WebhookEndpointsService } from './webhook-endpoints.service';

const listQuerySchema = z.object({ environment: z.enum(['live', 'sandbox']).optional() });

/** Dashboard API (session token) for a merchant's webhook endpoints. Secrets are only ever returned by create and rotate. */
@Controller('merchant/webhook-endpoints')
@UseGuards(SessionAuthGuard, RolesGuard)
@Roles('OWNER', 'DEVELOPER')
export class WebhookEndpointsController {
  constructor(private readonly endpoints: WebhookEndpointsService) {}

  @Post()
  create(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(createWebhookEndpointSchema)) body: CreateWebhookEndpointInput,
    @Req() req: Request,
  ) {
    return this.endpoints.create(user, body, req.ip);
  }

  @Get()
  async list(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(listQuerySchema)) query: z.infer<typeof listQuerySchema>,
  ) {
    const environment = query.environment ? (query.environment === 'live' ? 'LIVE' : 'SANDBOX') : undefined;
    return { data: await this.endpoints.list(user.merchantId, environment) };
  }

  @Get(':id')
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.endpoints.get(user.merchantId, id);
  }

  @Patch(':id')
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(updateWebhookEndpointSchema)) body: UpdateWebhookEndpointInput,
    @Req() req: Request,
  ) {
    return this.endpoints.update(user, id, body, req.ip);
  }

  @Delete(':id')
  @HttpCode(204)
  remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    return this.endpoints.remove(user, id, req.ip);
  }

  @Post(':id/rotate-secret')
  @HttpCode(200)
  rotate(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    return this.endpoints.rotate(user, id, req.ip);
  }

  @Post(':id/test')
  @HttpCode(202)
  test(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.endpoints.sendTest(user.merchantId, id);
  }
}
