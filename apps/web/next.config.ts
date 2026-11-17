import path from 'node:path';
import type { NextConfig } from 'next';

/** Headers that never change per request. The Content-Security-Policy needs a nonce, so middleware.ts sets it. */
const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=()' },
];

const nextConfig: NextConfig = {
  transpilePackages: ['@upi/shared'],
  poweredByHeader: false,
  // A self-contained server (node server.js) for the Docker image; the root is the monorepo so workspace
  // packages and the docs file are traced in.
  output: 'standalone',
  outputFileTracingRoot: path.join(__dirname, '../..'),
  // /docs/guide reads the repo's integration guide at request time: ship that file with the server build.
  outputFileTracingIncludes: { '/docs/guide': ['../../docs/integration-guide.md'] },
  headers() {
    return Promise.resolve([
      { source: '/:path*', headers: securityHeaders },
      // Signed-in and account pages hold private data: never keep them in a shared or browser cache.
      {
        source: '/:page(dashboard|admin|login|signup|verify-email|forgot-password|reset-password|2fa|invite)/:rest*',
        headers: [{ key: 'Cache-Control', value: 'no-store' }],
      },
    ]);
  },
};

export default nextConfig;
