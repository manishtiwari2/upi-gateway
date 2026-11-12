import Link from 'next/link';
import type { ReactNode } from 'react';
import { Alert } from '../../../components/Alert';
import { Button } from '../../../components/Button';
import type { DashboardEnvironment } from '../../../lib/server/session';
import type { Me } from '../../../lib/server/me';
import { logoutAction, setEnvironmentAction } from '../actions';
import { MerchantSwitcher } from './MerchantSwitcher';
import { NAV } from './nav';
import { NavLinks } from './NavLinks';
import { ResendVerification } from './ResendVerification';
import styles from './shell.module.css';

/** Sidebar, top bar (merchant, live/sandbox, account) and the notices every signed-in page shares. */
export function Shell({
  me,
  environment,
  children,
}: {
  me: Me;
  environment: DashboardEnvironment;
  children: ReactNode;
}) {
  const items = NAV.filter((item) => item.roles.includes(me.user.role));
  const initial = (me.user.name.trim()[0] ?? me.user.email[0] ?? '?').toUpperCase();

  return (
    <div className={styles.shell}>
      <a href="#main" className="skip-link">
        Skip to content
      </a>

      <aside className={styles.sidebar}>
        <Link href="/dashboard" className={styles.brand}>
          UPI Gateway
        </Link>
        <nav aria-label="Main">
          <NavLinks items={items} />
        </nav>
      </aside>

      <div className={styles.main}>
        <header className={styles.topbar}>
          <MerchantSwitcher memberships={me.memberships} />
          <span className={styles.spacer} />

          <form action={setEnvironmentAction} className={styles.segment} role="group" aria-label="Environment">
            <button
              type="submit"
              name="environment"
              value="sandbox"
              className={styles.segmentButton}
              aria-pressed={environment === 'sandbox'}
            >
              Sandbox
            </button>
            <button
              type="submit"
              name="environment"
              value="live"
              className={styles.segmentButton}
              aria-pressed={environment === 'live'}
            >
              Live
            </button>
          </form>

          <details className={styles.account}>
            <summary aria-label="Account menu">{initial}</summary>
            <div className={styles.accountMenu}>
              <div>
                <p className={styles.accountName}>{me.user.name}</p>
                <p className={styles.accountMeta}>{me.user.email}</p>
                <p className={styles.accountMeta}>Role: {me.user.role}</p>
              </div>
              {me.user.is_admin ? <Link href="/admin">Admin panel</Link> : null}
              <form action={logoutAction}>
                <Button type="submit" variant="secondary" small full>
                  Log out
                </Button>
              </form>
            </div>
          </details>
        </header>

        <div className={styles.banners}>
          {!me.user.email_verified ? (
            <Alert tone="warning">
              <div className={styles.bannerRow}>
                <span>Verify your email address to get live API keys and to be approved for live payments.</span>
                <ResendVerification />
              </div>
            </Alert>
          ) : null}
          {me.merchant?.status === 'pending_review' ? (
            <Alert tone="info">
              Your business is waiting for approval. Sandbox works now; live payments open once it is approved.
            </Alert>
          ) : null}
          {me.merchant?.status === 'suspended' ? (
            <Alert tone="error">This merchant account is suspended. Contact support to restore access.</Alert>
          ) : null}
        </div>

        <main id="main" className={styles.content} tabIndex={-1}>
          {children}
        </main>
      </div>
    </div>
  );
}
