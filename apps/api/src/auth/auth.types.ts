import type { MemberRole } from '@prisma/client';

/** Dashboard user resolved from a JWT, attached to the request by JwtAuthGuard. */
export interface AuthUser {
  userId: string;
  email: string;
  isAdmin: boolean;
  merchantId: string;
  role: MemberRole;
}

export interface JwtPayload {
  sub: string;
}
