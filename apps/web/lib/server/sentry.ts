import * as Sentry from '@sentry/nextjs';

/**
 * Server-side error reporting for the web app, only when SENTRY_DSN is set. Nothing runs in the browser, so the
 * CSP needs no Sentry host. No cookies (the session token lives in one), headers, bodies or query strings are sent.
 */
export function initServerSentry(): void {
  const dsn = process.env.SENTRY_DSN;
  if (!dsn) return;
  Sentry.init({
    dsn,
    environment: process.env.NODE_ENV,
    tracesSampleRate: 0,
    dataCollection: { userInfo: false, cookies: false, httpHeaders: false, httpBodies: [], urlQueryParams: false },
    beforeSend(event) {
      if (event.request) {
        delete event.request.cookies;
        delete event.request.headers;
        delete event.request.data;
        delete event.request.query_string;
      }
      return event;
    },
  });
}
