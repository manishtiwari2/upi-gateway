import type { MemberRole, Me } from './me';

/** Who may open which dashboard area. The API enforces the same rules; this only decides what to show. */
export const ROLE_RULES = {
  orders: ['owner', 'developer', 'support'],
  utrReview: ['owner', 'support'],
  refunds: ['owner'],
  paymentAccounts: ['owner', 'developer'],
  paymentAccountsManage: ['owner'],
  apiKeys: ['owner', 'developer'],
  webhooks: ['owner', 'developer'],
  settings: ['owner', 'developer'],
  businessName: ['owner'],
  team: ['owner'],
} as const satisfies Record<string, readonly MemberRole[]>;

export type Area = keyof typeof ROLE_RULES;

export function can(me: Pick<Me, 'user'>, area: Area): boolean {
  return (ROLE_RULES[area] as readonly MemberRole[]).includes(me.user.role);
}
