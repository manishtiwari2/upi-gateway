import Link from 'next/link';
import type { ButtonHTMLAttributes, ReactNode } from 'react';
import styles from './Button.module.css';

type Variant = 'primary' | 'secondary' | 'danger' | 'ghost';

interface Look {
  variant?: Variant;
  small?: boolean;
  full?: boolean;
}

const classes = ({ variant = 'primary', small, full }: Look) =>
  [styles.button, styles[variant], small ? styles.small : '', full ? styles.full : ''].filter(Boolean).join(' ');

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement>, Look {
  /** Shows a spinner and blocks clicks while a request is running. */
  loading?: boolean;
}

export function Button({ variant, small, full, loading, disabled, children, ...rest }: ButtonProps) {
  return (
    <button
      type="button"
      {...rest}
      className={classes({ variant, small, full })}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
    >
      {loading ? <span className={styles.spinner} aria-hidden="true" /> : null}
      {children}
    </button>
  );
}

export function ButtonLink({ href, children, ...look }: Look & { href: string; children: ReactNode }) {
  return (
    <Link href={href} className={classes(look)}>
      {children}
    </Link>
  );
}
