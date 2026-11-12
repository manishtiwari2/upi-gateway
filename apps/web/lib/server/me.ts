import { cache } from 'react';
import { redirect } from 'next/navigation';
import { ApiError } from '../api';
import { apiRequest } from './api';
import { getSessionToken } from './session';

export type MemberRole = 'owner' | 'developer' | 'support';

/** Response of GET /v1/auth/me. */
export interface Me {
  user: {
    id: string;
    name: string;
    email: string;
    is_admin: boolean;
    email_verified: boolean;
    two_factor_enabled: boolean;
    role: MemberRole;
  };
  merchant: { id: string; name: string; status: 'pending_review' | 'active' | 'suspended' } | null;
  memberships: {
    merchant_id: string;
    merchant_name: string;
    merchant_status: string;
    role: MemberRole;
    active: boolean;
  }[];
  session: { id: string; two_factor_verified: boolean };
}

/** The signed-in user, or null. Asked once per request, however many components need it. */
export const getMe = cache(async (): Promise<Me | null> => {
  const token = await getSessionToken();
  if (!token) return null;
  try {
    return await apiRequest<Me>('/auth/me', { token });
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return null;
    throw error;
  }
});

export async function requireMe(): Promise<Me> {
  const me = await getMe();
  if (!me) redirect('/login?expired=1');
  return me;
}
