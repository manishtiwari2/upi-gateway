import Link from 'next/link';
import styles from './Logo.module.css';

export const BRAND = 'SmartUPI';

/** Original SmartUPI mark: a rounded square with a rupee-style stroke. `tone` picks colours for band or surface. */
export function LogoMark({ size = 30 }: { size?: number }) {
  return (
    <svg className={styles.mark} width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <rect width="32" height="32" rx="9" className={styles.tile} />
      <path
        d="M10 10.5h12M10 15h12M10 10.5c5 0 7 2.2 7 4.5s-2.5 4-7 4l7 4.5"
        fill="none"
        className={styles.stroke}
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function Logo({ href = '/', tone = 'surface' }: { href?: string; tone?: 'surface' | 'band' }) {
  return (
    <Link href={href} className={`${styles.logo} ${styles[tone]}`}>
      <LogoMark />
      <span>{BRAND}</span>
    </Link>
  );
}
