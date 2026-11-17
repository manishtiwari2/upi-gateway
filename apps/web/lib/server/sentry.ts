import * as Sentry from '@sentry/nextjs';

/** Masks 12-digit runs (UTRs), bearer tokens and secret prefixes, and cuts query strings off URLs. */
function scrubText(text: string): string {
  return text
    .replace(/\b\d{12}\b/g, (utr) => `********${utr.slice(-4)}`)
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/\b(whsec_|sk_live_|sk_test_)[A-Za-z0-9_-]+/g, '$1[REDACTED]')
    .replace(/(https?:\/\/[^\s?#"']+)\?[^\s#"']*/gi, '$1?[REDACTED]');
}

/** Outgoing HTTP breadcrumbs are dropped (API URLs with ids and queries); others keep a scrubbed message. */
function scrubBreadcrumb(crumb: Sentry.Breadcrumb): Sentry.Breadcrumb | null {
  if (crumb.category === 'http' || crumb.category === 'fetch') return null;
  return { ...crumb, message: crumb.message === undefined ? undefined : scrubText(crumb.message), data: undefined };
}

/**
 * Server-side error reporting for the web app, only when SENTRY_DSN is set. Nothing runs in the browser, so the
 * CSP needs no Sentry host. No cookies (the session token lives in one), headers, bodies or query strings are
 * sent, and error messages and breadcrumbs are scrubbed.
 */
export function initServerSentry(): void {
  const dsn = process.env.SENTRY_DSN;
  if (!dsn) return;
  Sentry.init({
    dsn,
    environment: process.env.NODE_ENV,
    tracesSampleRate: 0,
    dataCollection: { userInfo: false, cookies: false, httpHeaders: false, httpBodies: [], urlQueryParams: false },
    beforeBreadcrumb: (crumb) => scrubBreadcrumb(crumb),
    beforeSend(event) {
      if (event.request) {
        delete event.request.cookies;
        delete event.request.headers;
        delete event.request.data;
        delete event.request.query_string;
        if (event.request.url) event.request.url = scrubText(event.request.url);
      }
      if (event.message) event.message = scrubText(event.message);
      for (const exception of event.exception?.values ?? []) {
        if (exception.value) exception.value = scrubText(exception.value);
      }
      event.breadcrumbs = event.breadcrumbs?.flatMap((crumb) => {
        const safe = scrubBreadcrumb(crumb);
        return safe ? [safe] : [];
      });
      return event;
    },
  });
}
