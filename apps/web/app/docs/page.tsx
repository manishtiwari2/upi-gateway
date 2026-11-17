import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { API_URL } from '../../lib/api';
import { SCALAR_SCRIPT } from '../../lib/docs';
import styles from './docs.module.css';

export const metadata: Metadata = { title: 'API reference' };

/** Scalar's theme variables mapped to our tokens, so the reference follows the SmartUPI look and dark mode. */
const SCALAR_CSS = `
.scalar-app, .light-mode, .dark-mode {
  --scalar-font: var(--font);
  --scalar-radius: var(--radius-sm);
  --scalar-radius-lg: var(--radius);
  --scalar-color-1: var(--text);
  --scalar-color-2: var(--text-2);
  --scalar-color-3: var(--muted);
  --scalar-color-accent: var(--accent);
  --scalar-background-1: var(--surface);
  --scalar-background-2: var(--surface-2);
  --scalar-background-3: var(--surface-3);
  --scalar-background-accent: var(--accent-soft);
  --scalar-border-color: var(--border);
}`;

/** JSON that is safe inside an inline <script> (no "</script>" breakout). */
function inlineJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\u003c');
}

export default async function ApiReferencePage() {
  const nonce = (await headers()).get('x-nonce') ?? undefined;
  const config = {
    url: `${API_URL}/v1/openapi.json`,
    // Fonts come from our own page; Scalar's default would load them from its CDN, which the CSP blocks.
    withDefaultFonts: false,
    // Our theme cookie decides light or dark (the tokens above), not a second toggle.
    hideDarkModeToggle: true,
    customCss: SCALAR_CSS,
  };

  return (
    <>
      <h1 className="sr-only">SmartUPI API reference</h1>
      <div id="api-reference" className={styles.reference}>
        <noscript>
          The API reference needs JavaScript. The raw OpenAPI document is at{' '}
          <a href={`${API_URL}/v1/openapi.json`}>/v1/openapi.json</a>.
        </noscript>
      </div>
      {/* Loads the pinned Scalar script, then starts it. A script added by this nonced one may run (strict-dynamic). */}
      <script
        nonce={nonce}
        dangerouslySetInnerHTML={{
          __html:
            `(function(){var s=document.createElement('script');s.src=${inlineJson(SCALAR_SCRIPT)};` +
            `s.onload=function(){Scalar.createApiReference('#api-reference',${inlineJson(config)});};` +
            `document.head.appendChild(s);})();`,
        }}
      />
    </>
  );
}
