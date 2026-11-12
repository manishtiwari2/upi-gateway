import {
  Body,
  Controller,
  ForbiddenException,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import {
  createApiKeySchema,
  createPaymentAccountSchema,
  merchantSettingsSchema,
  updatePaymentAccountSchema,
  type CreateApiKeyInput,
  type CreatePaymentAccountInput,
  type MerchantSettingsInput,
  type UpdatePaymentAccountInput,
} from '@upi/shared';
import type { AuthUser } from '../auth/auth.types';
import { CurrentUser, Roles, RolesGuard } from '../auth/decorators';
import { SessionAuthGuard } from '../auth/session-auth.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { PlanService } from '../plans/plan.service';
import { PrismaService } from '../prisma/prisma.service';
import { ApiKeysService } from './api-keys.service';
import { PaymentAccountsService } from './payment-accounts.service';

@Controller('merchant')
@UseGuards(SessionAuthGuard, RolesGuard)
@Roles('OWNER', 'DEVELOPER')
export class MerchantController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly apiKeys: ApiKeysService,
    private readonly accounts: PaymentAccountsService,
    private readonly plans: PlanService,
  ) {}

  /** The plan, its limits and what has been used. Every role may see it. */
  @Get('plan')
  @Roles('OWNER', 'DEVELOPER', 'SUPPORT')
  plan(@CurrentUser() user: AuthUser) {
    return this.plans.summary(user.merchantId);
  }

  // ── Settings ────────────────────────────────────────────────────────────────
  @Get('settings')
  async settings(@CurrentUser() user: AuthUser) {
    const merchant = await this.prisma.merchant.findUniqueOrThrow({ where: { id: user.merchantId } });
    return this.toSettings(merchant);
  }

  @Patch('settings')
  async updateSettings(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(merchantSettingsSchema)) body: MerchantSettingsInput,
  ) {
    // The business name is the owner's to change; developers may still change the technical settings.
    if (body.name !== undefined && user.role !== 'OWNER') {
      throw new ForbiddenException('Only an owner can change the business name.');
    }
    const merchant = await this.prisma.merchant.update({
      where: { id: user.merchantId },
      data: {
        name: body.name,
        rotationMode:
          body.rotation_mode === undefined ? undefined : body.rotation_mode === 'random' ? 'RANDOM' : 'DEFAULT_FIRST',
        allowedRedirectDomains: body.allowed_redirect_domains ? [...new Set(body.allowed_redirect_domains)] : undefined,
      },
    });
    return this.toSettings(merchant);
  }

  // ── API keys ────────────────────────────────────────────────────────────────
  @Post('api-keys')
  createKey(@CurrentUser() user: AuthUser, @Body(new ZodValidationPipe(createApiKeySchema)) body: CreateApiKeyInput) {
    return this.apiKeys.create(user.merchantId, body.environment === 'live' ? 'LIVE' : 'SANDBOX');
  }

  @Get('api-keys')
  listKeys(@CurrentUser() user: AuthUser) {
    return this.apiKeys.list(user.merchantId);
  }

  @Delete('api-keys/:id')
  @HttpCode(204)
  revokeKey(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.apiKeys.revoke(user.merchantId, id);
  }

  // ── Payment accounts ────────────────────────────────────────────────────────
  @Post('payment-accounts')
  @Roles('OWNER')
  createAccount(
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
    @Body(new ZodValidationPipe(createPaymentAccountSchema)) body: CreatePaymentAccountInput,
  ) {
    return this.accounts.create(user.merchantId, body, user, req.ip);
  }

  @Get('payment-accounts')
  listAccounts(@CurrentUser() user: AuthUser) {
    return this.accounts.list(user.merchantId);
  }

  @Patch('payment-accounts/:id')
  @Roles('OWNER')
  updateAccount(
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(updatePaymentAccountSchema)) body: UpdatePaymentAccountInput,
  ) {
    return this.accounts.update(user.merchantId, id, body, user, req.ip);
  }

  private toSettings(merchant: {
    id: string;
    name: string;
    status: string;
    rotationMode: string;
    allowedRedirectDomains: string[];
  }) {
    return {
      id: merchant.id,
      name: merchant.name,
      status: merchant.status.toLowerCase(),
      rotation_mode: merchant.rotationMode === 'RANDOM' ? 'random' : 'default_first',
      allowed_redirect_domains: merchant.allowedRedirectDomains,
    };
  }
}
