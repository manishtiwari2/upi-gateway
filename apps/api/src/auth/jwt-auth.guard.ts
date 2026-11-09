import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import { PrismaService } from '../prisma/prisma.service';
import type { AuthUser, JwtPayload } from './auth.types';

/** Dashboard authentication: `Authorization: Bearer <jwt>`. */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request & { authUser?: AuthUser }>();
    const [scheme, token] = (request.headers.authorization ?? '').split(' ');
    if (scheme !== 'Bearer' || !token) throw new UnauthorizedException();

    let payload: JwtPayload;
    try {
      payload = await this.jwt.verifyAsync<JwtPayload>(token);
    } catch {
      throw new UnauthorizedException();
    }

    // Phase 1: one merchant per user (the one created at signup).
    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      include: { memberships: { orderBy: { createdAt: 'asc' }, take: 1 } },
    });
    const membership = user?.memberships[0];
    if (!user || !membership) throw new UnauthorizedException();

    request.authUser = {
      userId: user.id,
      email: user.email,
      isAdmin: user.isAdmin,
      merchantId: membership.merchantId,
      role: membership.role,
    };
    return true;
  }
}
