import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import { Alert } from '../../../components/Alert';
import { ButtonLink } from '../../../components/Button';
import { Logo } from '../../../components/Logo';
import { ToastProvider } from '../../../components/Toast';
import { requireMe } from '../../../lib/server/me';
import styles from './admin.module.css';

/**
 * Platform admins only. Anyone else sees a plain "not found", so the panel's existence is not advertised.
 * An admin must also have two-factor authentication on and be in a session opened with it; the API enforces that
 * too, this just explains it instead of showing errors.
 */
export default async function AdminLayout({ children }: { children: ReactNode }) {
  const me = await requireMe();
  if (!me.user.is_admin) notFound();
  const secured = me.user.two_factor_enabled && me.session.two_factor_verified;

  return (
    <ToastProvider>
      <div className={styles.shell}>
        <a href="#main" className="skip-link">
          Skip to content
        </a>
        <header className={styles.bar}>
          <Logo href="/admin" tone="band" />
          <span className={styles.badge}>Admin</span>
          <nav aria-label="Admin">
            <ul className={styles.nav}>
              <li>
                <Link href="/admin">Merchants</Link>
              </li>
              <li>
                <Link href="/admin/audit-logs">Audit log</Link>
              </li>
            </ul>
          </nav>
          <Link href="/dashboard">Back to the dashboard</Link>
        </header>
        <main id="main" className={styles.content} tabIndex={-1}>
          {secured ? (
            children
          ) : (
            <>
              <Alert tone="warning">
                {me.user.two_factor_enabled
                  ? 'This session was opened without a two-factor code. Log out and log in again with a code to use the admin panel.'
                  : 'Admins must turn on two-factor authentication before using the admin panel.'}
              </Alert>
              <div>
                <ButtonLink href="/dashboard/account">Go to your account</ButtonLink>
              </div>
            </>
          )}
        </main>
      </div>
    </ToastProvider>
  );
}
