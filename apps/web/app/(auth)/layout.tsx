import type { ReactNode } from 'react';
import { Icon } from '../../components/Icon';
import { Logo } from '../../components/Logo';
import styles from './auth.module.css';

const POINTS = [
  { icon: 'bank' as const, text: 'Payments go straight to your own bank or gateway account.' },
  { icon: 'shield' as const, text: 'Every payment is verified with the provider before it counts.' },
  { icon: 'lock' as const, text: 'Two-factor login, team roles and a full audit log.' },
];

/** Sign-in pages: the blue brand panel on the left (a header strip on phones) and the form card. */
export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className={styles.page}>
      <aside className={styles.panel}>
        <Logo href="/" tone="band" />
        <div className={styles.panelBody}>
          <p className={styles.panelTitle}>UPI payments, straight to your bank.</p>
          <ul className={styles.points}>
            {POINTS.map((point) => (
              <li key={point.text}>
                <span className={styles.pointIcon}>
                  <Icon name={point.icon} size={18} />
                </span>
                {point.text}
              </li>
            ))}
          </ul>
        </div>
        <p className={styles.panelFoot}>We never hold your money.</p>
      </aside>
      <main className={styles.formSide}>
        <div className={styles.card}>{children}</div>
      </main>
    </div>
  );
}
