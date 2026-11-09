import { Controller, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import type { MerchantStatus } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { AdminGuard, CurrentUser } from '../auth/decorators';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PrismaService } from '../prisma/prisma.service';

/** Minimal admin actions for Phase 1. The full admin panel comes in Phase 5. */
@Controller('admin/merchants')
@UseGuards(JwtAuthGuard, AdminGuard)
export class AdminController {
  constructor(private readonly prisma: PrismaService) {}

  @Post(':id/approve')
  @HttpCode(200)
  approve(@CurrentUser() admin: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.setStatus(admin, id, 'ACTIVE', 'merchant.approve');
  }

  @Post(':id/suspend')
  @HttpCode(200)
  suspend(@CurrentUser() admin: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.setStatus(admin, id, 'SUSPENDED', 'merchant.suspend');
  }

  private async setStatus(admin: AuthUser, id: string, status: MerchantStatus, action: string) {
    const merchant = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.merchant.findUnique({ where: { id } });
      if (!existing) throw new NotFoundException('Merchant not found.');

      await tx.auditLog.create({
        data: {
          actorId: admin.userId,
          actorEmail: admin.email,
          action,
          targetType: 'merchant',
          targetId: id,
          metadata: { from: existing.status, to: status },
        },
      });
      return tx.merchant.update({ where: { id }, data: { status } });
    });
    return { id: merchant.id, status: merchant.status.toLowerCase() };
  }
}
