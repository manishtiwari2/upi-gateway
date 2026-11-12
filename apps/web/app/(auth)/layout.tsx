import Link from 'next/link';
import type { ReactNode } from 'react';
import styles from './auth.module.css';

export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <main className={styles.page}>
      <Link href="/login" className={styles.brand}>
        UPI Gateway
      </Link>
      <div className={styles.card}>{children}</div>
    </main>
  );
}
