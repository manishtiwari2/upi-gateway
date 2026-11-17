'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Icon } from '../../../components/Icon';
import styles from './shell.module.css';
import { NAV_GROUPS, type NavItem } from './nav';

export function NavLinks({ items }: { items: Pick<NavItem, 'href' | 'label' | 'icon' | 'group'>[] }) {
  const pathname = usePathname();
  const groups = (Object.keys(NAV_GROUPS) as NavItem['group'][])
    .map((group) => ({ group, title: NAV_GROUPS[group], links: items.filter((item) => item.group === group) }))
    .filter((g) => g.links.length > 0);

  return (
    <div className={styles.navGroups}>
      {groups.map(({ group, title, links }) => (
        <div key={group} className={styles.navGroup}>
          {title ? (
            <p className={styles.navGroupTitle} aria-hidden="true">
              {title}
            </p>
          ) : null}
          <ul className={styles.navList}>
            {links.map((item) => {
              const active = item.href === '/dashboard' ? pathname === item.href : pathname.startsWith(item.href);
              return (
                <li key={item.href}>
                  <Link href={item.href} className={styles.navLink} aria-current={active ? 'page' : undefined}>
                    <Icon name={item.icon} size={18} className={styles.navIcon} />
                    {item.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </div>
  );
}
