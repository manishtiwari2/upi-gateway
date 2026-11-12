import styles from './Skeleton.module.css';

/** Grey placeholder lines shown while a page loads. */
export function Skeleton({ lines = 3 }: { lines?: number }) {
  return (
    <div role="status" aria-label="Loading" style={{ display: 'grid', gap: 10 }}>
      {Array.from({ length: lines }, (_, i) => (
        <span key={i} className={styles.skeleton} style={{ width: i === lines - 1 ? '60%' : '100%' }} />
      ))}
    </div>
  );
}
