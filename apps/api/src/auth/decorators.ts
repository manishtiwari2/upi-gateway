import {
  CanActivate,
  createParamDecorator,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { MemberRole } from '@prisma/client';
import type { Request } from 'express';
import type { AuthUser } from './auth.types';

type AuthedRequest = Request & { authUser?: AuthUser };

function authUserOf(context: ExecutionContext): AuthUser | undefined {
  return context.switchToHttp().getRequest<AuthedRequest>().authUser;
}

export const CurrentUser = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AuthUser => authUserOf(context) as AuthUser,
);

const ROLES_KEY = 'roles';
/** Restrict a dashboard route to these merchant roles. Use after SessionAuthGuard. */
export const Roles = (...roles: MemberRole[]) => SetMetadata(ROLES_KEY, roles);

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const roles = this.reflector.getAllAndOverride<MemberRole[] | undefined>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!roles?.length) return true;

    const user = authUserOf(context);
    if (!user || !roles.includes(user.role)) {
      throw new ForbiddenException('Your role cannot perform this action.');
    }
    return true;
  }
}

/** Platform admin with two-factor authentication on, in a session opened with it. Use after SessionAuthGuard. */
@Injectable()
export class AdminGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const user = authUserOf(context);
    if (!user?.isAdmin) throw new ForbiddenException();
    if (!user.twoFactorEnabled || !user.twoFactorVerified) {
      throw new ForbiddenException({
        statusCode: 403,
        error: 'Forbidden',
        code: 'two_factor_required',
        message: 'Turn on two-factor authentication to use admin features.',
      });
    }
    return true;
  }
}
