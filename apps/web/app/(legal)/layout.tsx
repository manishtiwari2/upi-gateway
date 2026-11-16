import type { ReactNode } from 'react';
import { SiteFooter, SiteHeader } from '../../components/SiteChrome';
import { getMe } from '../../lib/server/me';
import styles from './legal.module.css';

/** Public text pages (terms, privacy). Every one starts with the template notice. */
export default async function LegalLayout({ children }: { children: ReactNode }) {
  const me = await getMe();
  return (
    <div className={styles.page}>
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      <SiteHeader signedIn={Boolean(me)} />
      <main id="main" className={styles.main}>
        <p className={styles.notice} role="note">
          <strong>Template, not legal advice.</strong> This page is a starting draft. A qualified lawyer must review and
          complete it before launch. Text in [square brackets] is a placeholder to fill in.
        </p>
        <article className={styles.article}>{children}</article>
      </main>
      <SiteFooter />
    </div>
  );
}
