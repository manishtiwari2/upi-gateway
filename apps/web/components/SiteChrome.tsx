import Link from 'next/link';
import { BRAND, Logo } from './Logo';
import styles from './SiteChrome.module.css';

/** Header for public pages (landing, terms, privacy). `onBand` when it sits on the blue hero. */
export function SiteHeader({ signedIn, onBand = false }: { signedIn: boolean; onBand?: boolean }) {
  return (
    <header className={`${styles.header} ${onBand ? styles.onBand : ''}`}>
      <Logo href="/" tone={onBand ? 'band' : 'surface'} />
      <nav aria-label="Site" className={styles.nav}>
        <a href="/#how-it-works" className={styles.hideSmall}>
          How it works
        </a>
        <a href="/#pricing" className={styles.hideSmall}>
          Pricing
        </a>
        {/* Plain link: /docs has its own CSP, which only a full page load gets. */}
        <a href="/docs" className={styles.hideSmall}>
          Docs
        </a>
        {signedIn ? (
          <Link href="/dashboard" className={styles.cta}>
            Dashboard
          </Link>
        ) : (
          <>
            <Link href="/login">Log in</Link>
            <Link href="/signup" className={styles.cta}>
              Get started
            </Link>
          </>
        )}
      </nav>
    </header>
  );
}

export function SiteFooter() {
  return (
    <footer className={styles.footer}>
      <div className={styles.footerInner}>
        <div className={styles.footerBrand}>
          <Logo href="/" />
          <p>UPI payments straight into your own bank account. We never hold your money.</p>
        </div>
        <nav aria-label="Footer" className={styles.footerLinks}>
          <div>
            <p className={styles.footerTitle}>Product</p>
            <a href="/#how-it-works">How it works</a>
            <a href="/#pricing">Pricing</a>
            <a href="/#faq">FAQ</a>
          </div>
          <div>
            <p className={styles.footerTitle}>Developers</p>
            <a href="/docs">API docs</a>
            <Link href="/docs/guide">Integration guide</Link>
          </div>
          <div>
            <p className={styles.footerTitle}>Legal</p>
            <Link href="/terms">Terms</Link>
            <Link href="/privacy">Privacy</Link>
          </div>
        </nav>
      </div>
      <p className={styles.copy}>
        © {new Date().getFullYear()} {BRAND}. UPI is a trademark of NPCI; {BRAND} is not affiliated with NPCI. Payment
        app names are trademarks of their owners and are used only to describe compatibility.
      </p>
    </footer>
  );
}
