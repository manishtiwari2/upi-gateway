import type { MemberRole } from '@prisma/client';

/** Dashboard user resolved from a session token, attached to the request by SessionAuthGuard. */
export interface AuthUser {
  userId: string;
  email: string;
  isAdmin: boolean;
  /** The merchant this session is currently acting for (Session.activeMerchantId). */
  merchantId: string;
  role: MemberRole;
  sessionId: string;
  /** The user has 2FA turned on. */
  twoFactorEnabled: boolean;
  /** This session was opened with a valid second-factor code (or 2FA was set up in it). */
  twoFactorVerified: boolean;
}

/** Where a session was created from; stored for the "your sessions" list. */
export interface SessionMeta {
  ip?: string;
  userAgent?: string;
}
