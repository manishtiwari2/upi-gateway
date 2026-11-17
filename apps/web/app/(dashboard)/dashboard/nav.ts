import type { IconName } from '../../../components/Icon';
import type { MemberRole } from '../../../lib/server/me';

export interface NavItem {
  href: string;
  label: string;
  icon: IconName;
  /** Sidebar section the link sits under. */
  group: 'main' | 'setup' | 'account';
  /** Roles that may use the page. The API enforces the same rules; this only hides links people cannot use. */
  roles: MemberRole[];
}

const ALL: MemberRole[] = ['owner', 'developer', 'support'];
const OWNER_DEV: MemberRole[] = ['owner', 'developer'];

export const NAV: NavItem[] = [
  { href: '/dashboard', label: 'Overview', icon: 'home', group: 'main', roles: ALL },
  { href: '/dashboard/orders', label: 'Orders', icon: 'list', group: 'main', roles: ALL },
  { href: '/dashboard/payment-accounts', label: 'Payment accounts', icon: 'wallet', group: 'setup', roles: OWNER_DEV },
  { href: '/dashboard/api-keys', label: 'API keys', icon: 'key', group: 'setup', roles: OWNER_DEV },
  { href: '/dashboard/webhooks', label: 'Webhooks', icon: 'hook', group: 'setup', roles: OWNER_DEV },
  { href: '/dashboard/settings', label: 'Settings', icon: 'gear', group: 'setup', roles: OWNER_DEV },
  { href: '/dashboard/team', label: 'Team', icon: 'users', group: 'account', roles: ['owner'] },
  { href: '/dashboard/plan', label: 'Plan & usage', icon: 'chart', group: 'account', roles: ALL },
  { href: '/dashboard/account', label: 'Account', icon: 'user', group: 'account', roles: ALL },
];

export const NAV_GROUPS: Record<NavItem['group'], string | null> = { main: null, setup: 'Setup', account: 'Account' };
