import type { Metadata } from 'next';
import { Inter } from 'next/font/google';
import type { ReactNode } from 'react';
import { getTheme } from '../lib/server/session';
import './globals.css';

// Self-hosted by Next at build time: no request to Google from the browser, so the CSP keeps font-src 'self'.
const inter = Inter({ subsets: ['latin'], display: 'swap', variable: '--font-inter' });

export const metadata: Metadata = {
  title: { default: 'SmartUPI', template: '%s · SmartUPI' },
  description: 'Accept UPI payments straight into your own bank account, with signed webhooks.',
};

// Every page gets a per-request Content-Security-Policy nonce from middleware, which only works on
// pages rendered per request. (Nothing here is worth caching: it is all signed-in or per-order.)
export const dynamic = 'force-dynamic';

export default async function RootLayout({ children }: { children: ReactNode }) {
  const theme = await getTheme();
  return (
    <html lang="en" className={inter.variable} data-theme={theme === 'system' ? undefined : theme}>
      <body>{children}</body>
    </html>
  );
}
