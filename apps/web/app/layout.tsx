import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'UPI Gateway', template: '%s · UPI Gateway' },
  description: 'Accept UPI payments with signed webhooks.',
};

// Every page gets a per-request Content-Security-Policy nonce from middleware, which only works on
// pages rendered per request. (Nothing here is worth caching: it is all signed-in or per-order.)
export const dynamic = 'force-dynamic';

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
