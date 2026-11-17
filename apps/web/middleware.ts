import { NextResponse, type NextRequest } from 'next/server';
import { SCALAR_SCRIPT } from './lib/docs';
import { SESSION_COOKIE_NAMES } from './lib/server/config';

/**
 * 1. Signed-out visitors cannot open dashboard or admin pages: they are sent to /login (and back afterwards).
 *    This only checks that a session cookie exists; the API decides whether it is still valid.
 * 2. Every page gets a Content-Security-Policy with a fresh nonce, so only our own scripts run.
 */
const PROTECTED = /^\/(dashboard|admin)(\/|$)/;

const isDev = process.env.NODE_ENV === 'development';
const apiOrigin = (() => {
  try {
    return new URL(process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000').origin;
  } catch {
    return 'http://localhost:4000';
  }
})();

/**
 * Hosts the public /pay page may talk to or send the customer to, from the Phase 3 gateway integrations:
 * Cashfree's checkout script (sdk.cashfree.com), and form posts to Razorpay's and Paytm's hosted checkout.
 * PhonePe is a plain redirect, which CSP does not restrict. Nothing else is allowed.
 */
const GATEWAY = {
  script: ['https://sdk.cashfree.com'],
  connect: ['https://*.cashfree.com'],
  frame: ['https://*.cashfree.com'],
  form: ['https://*.razorpay.com', 'https://*.paytmpayments.com', 'https://*.paytmpayments.in'],
};

function contentSecurityPolicy(pathname: string, nonce: string): string {
  const isPay = pathname === '/pay' || pathname.startsWith('/pay/');
  // The API reference (not /docs/guide) runs the pinned Scalar script and reads /v1/openapi.json from the API.
  const isApiReference = pathname === '/docs';
  const script = [
    `'self'`,
    `'nonce-${nonce}'`,
    `'strict-dynamic'`,
    ...(isPay ? GATEWAY.script : []),
    ...(isApiReference ? [SCALAR_SCRIPT] : []),
  ];
  if (isDev) script.push(`'unsafe-eval'`); // React's dev tooling

  const directives: Record<string, string[]> = {
    'default-src': [`'self'`],
    'script-src': script,
    'style-src': [`'self'`, `'unsafe-inline'`],
    'img-src': [`'self'`, 'data:'],
    'font-src': [`'self'`],
    'connect-src': [
      `'self'`,
      ...(isPay ? [apiOrigin, ...GATEWAY.connect] : []),
      ...(isApiReference ? [apiOrigin] : []),
      ...(isDev ? ['ws:'] : []),
    ],
    'frame-src': isPay ? GATEWAY.frame : [`'none'`],
    'form-action': [`'self'`, ...(isPay ? GATEWAY.form : [])],
    'frame-ancestors': [`'none'`],
    'base-uri': [`'self'`],
    'object-src': [`'none'`],
  };
  return Object.entries(directives)
    .map(([name, values]) => `${name} ${values.join(' ')}`)
    .join('; ');
}

export function middleware(request: NextRequest) {
  const { pathname, search } = request.nextUrl;

  if (PROTECTED.test(pathname) && !SESSION_COOKIE_NAMES.some((name) => request.cookies.has(name))) {
    const login = new URL('/login', request.url);
    login.searchParams.set('next', pathname + search);
    return NextResponse.redirect(login);
  }

  const nonce = btoa(crypto.randomUUID());
  const csp = contentSecurityPolicy(pathname, nonce);
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('content-security-policy', csp); // Next reads the nonce from here and tags its own scripts

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set('Content-Security-Policy', csp);
  return response;
}

export const config = {
  matcher: [
    {
      source: '/((?!_next/static|_next/image|favicon.ico).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
};
