import {
  Body,
  Controller,
  Get,
  HttpCode,
  Ip,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  adminAuditQuerySchema,
  adminMerchantsQuerySchema,
  adminReasonSchema,
  changePlanSchema,
  type AdminAuditQuery,
  type AdminMerchantsQuery,
  type AdminReasonInput,
  type ChangePlanInput,
} from '@upi/shared';
import type { AuthUser } from '../auth/auth.types';
import { AdminGuard, CurrentUser } from '../auth/decorators';
import { SessionAuthGuard } from '../auth/session-auth.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { AdminService } from './admin.service';

/** Platform admin panel API. AdminGuard needs an admin with 2FA on, in a session opened with a code. */
@Controller('admin')
@UseGuards(SessionAuthGuard, AdminGuard)
export class AdminController {
  constructor(private readonly admin: AdminService) {}

  @Get('merchants')
  merchants(@Query(new ZodValidationPipe(adminMerchantsQuerySchema)) query: AdminMerchantsQuery) {
    return this.admin.listMerchants(query);
  }

  @Get('merchants/:id')
  merchant(@Param('id', ParseUUIDPipe) id: string) {
    return this.admin.getMerchant(id);
  }

  @Post('merchants/:id/approve')
  @HttpCode(200)
  approve(
    @CurrentUser() admin: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(adminReasonSchema)) body: AdminReasonInput,
    @Ip() ip: string,
  ) {
    return this.admin.setStatus(admin, id, 'ACTIVE', body.reason, ip);
  }

  @Post('merchants/:id/suspend')
  @HttpCode(200)
  suspend(
    @CurrentUser() admin: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(adminReasonSchema)) body: AdminReasonInput,
    @Ip() ip: string,
  ) {
    return this.admin.setStatus(admin, id, 'SUSPENDED', body.reason, ip);
  }

  @Patch('merchants/:id/plan')
  changePlan(
    @CurrentUser() admin: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(changePlanSchema)) body: ChangePlanInput,
    @Ip() ip: string,
  ) {
    return this.admin.changePlan(admin, id, body.plan, body.reason, ip);
  }

  @Get('audit-logs')
  auditLogs(@Query(new ZodValidationPipe(adminAuditQuerySchema)) query: AdminAuditQuery) {
    return this.admin.auditLogs(query);
  }
}
