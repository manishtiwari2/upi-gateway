import type { MemberRole } from '../../../lib/server/me';

export interface NavItem {
  href: string;
  label: string;
  /** Roles that may use the page. The API enforces the same rules; this only hides links people cannot use. */
  roles: MemberRole[];
}

const ALL: MemberRole[] = ['owner', 'developer', 'support'];
const OWNER_DEV: MemberRole[] = ['owner', 'developer'];

export const NAV: NavItem[] = [
  { href: '/dashboard', label: 'Overview', roles: ALL },
  { href: '/dashboard/orders', label: 'Orders', roles: ALL },
  { href: '/dashboard/payment-accounts', label: 'Payment accounts', roles: OWNER_DEV },
  { href: '/dashboard/api-keys', label: 'API keys', roles: OWNER_DEV },
  { href: '/dashboard/webhooks', label: 'Webhooks', roles: OWNER_DEV },
  { href: '/dashboard/settings', label: 'Settings', roles: OWNER_DEV },
  { href: '/dashboard/team', label: 'Team', roles: ['owner'] },
  { href: '/dashboard/plan', label: 'Plan & usage', roles: ALL },
  { href: '/dashboard/account', label: 'Account', roles: ALL },
];
