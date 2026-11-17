import type { ReactNode } from 'react';
import { SiteFooter, SiteHeader } from '../../components/SiteChrome';
import { getMe } from '../../lib/server/me';
import styles from './docs.module.css';

/**
 * Public developer docs: the API reference (/docs) and the integration guide (/docs/guide).
 * The tabs are plain links on purpose: /docs has its own CSP (the Scalar script), which only a full page load gets.
 */
export default async function DocsLayout({ children }: { children: ReactNode }) {
  const me = await getMe();
  return (
    <div className={styles.page}>
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      <SiteHeader signedIn={Boolean(me)} />
      <nav aria-label="Docs" className={styles.tabs}>
        <a href="/docs">API reference</a>
        <a href="/docs/guide">Integration guide</a>
      </nav>
      <main id="main" className={styles.main}>
        {children}
      </main>
      <SiteFooter />
    </div>
  );
}
