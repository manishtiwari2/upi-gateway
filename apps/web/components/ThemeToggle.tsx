import { setThemeAction } from '../app/theme-actions';
import { getTheme, type Theme } from '../lib/server/session';
import styles from './ThemeToggle.module.css';

const LABELS: Record<Theme, string> = { light: 'Light', dark: 'Dark', system: 'System' };

/** Light / Dark / System switch. A plain form, so it works without JavaScript and needs no inline script. */
export async function ThemeToggle({ tone = 'surface' }: { tone?: 'surface' | 'band' }) {
  const current = await getTheme();
  return (
    <form action={setThemeAction} className={`${styles.group} ${styles[tone]}`} role="group" aria-label="Theme">
      {(Object.keys(LABELS) as Theme[]).map((theme) => (
        <button
          key={theme}
          type="submit"
          name="theme"
          value={theme}
          className={styles.option}
          aria-pressed={current === theme}
        >
          {LABELS[theme]}
        </button>
      ))}
    </form>
  );
}
