import * as Sentry from '@sentry/node';
import { maskUtr, scrubText } from '../common/mask';
import { redactUrl } from '../common/redact-url';

const SECRET_HEADERS = ['authorization', 'cookie', 'x-api-secret', 'x-api-key', 'webhook-signature', 'set-cookie'];
const SECRET_KEYS = /pass(word)?|secret|token|credential|authorization|cookie|api[-_]?key/i;
const UTR_KEYS = /^(utr|customer_utr)$/i;

/** Removes credentials and masks UTRs anywhere in an object (event extras, contexts, breadcrumbs data). */
export function scrub(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return scrubText(value);
  if (depth > 6 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => scrub(item, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (SECRET_KEYS.test(key)) out[key] = '[REDACTED]';
    else if (UTR_KEYS.test(key) && typeof item === 'string') out[key] = maskUtr(item);
    else out[key] = scrub(item, depth + 1);
  }
  return out;
}

/**
 * Outgoing HTTP breadcrumbs are dropped: they carry merchant webhook URLs and provider URLs, whose query strings
 * may hold secrets. Other breadcrumbs keep their shape with text and data scrubbed.
 */
export function scrubBreadcrumb(crumb: Sentry.Breadcrumb): Sentry.Breadcrumb | null {
  if (crumb.category === 'http' || crumb.category === 'fetch') return null;
  return {
    ...crumb,
    message: crumb.message === undefined ? undefined : scrubText(crumb.message),
    data: crumb.data === undefined ? undefined : (scrub(crumb.data) as typeof crumb.data),
  };
}

/** Sentry's beforeSend: no request bodies, cookies or credential headers ever leave the process. */
export function scrubEvent<T extends Sentry.ErrorEvent>(event: T): T {
  if (event.request) {
    delete event.request.data;
    delete event.request.cookies;
    delete event.request.query_string;
    if (event.request.url) event.request.url = redactUrl(event.request.url);
    const headers = event.request.headers ?? {};
    for (const name of Object.keys(headers)) {
      if (SECRET_HEADERS.includes(name.toLowerCase())) headers[name] = '[REDACTED]';
    }
  }
  if (event.transaction) event.transaction = redactUrl(event.transaction);
  if (event.message) event.message = scrubText(event.message);
  for (const exception of event.exception?.values ?? []) {
    if (exception.value) exception.value = scrubText(exception.value);
  }
  if (event.extra) event.extra = scrub(event.extra) as typeof event.extra;
  if (event.contexts) event.contexts = scrub(event.contexts) as typeof event.contexts;
  event.breadcrumbs = event.breadcrumbs?.flatMap((crumb) => {
    const safe = scrubBreadcrumb(crumb);
    return safe ? [safe] : [];
  });
  return event;
}

/**
 * Error reporting, only when SENTRY_DSN is set (otherwise Sentry stays a no-op). Call first thing in main.ts and
 * worker.ts. No performance tracing, no cookies, bodies or user data: errors only, scrubbed before they are sent.
 */
export function initSentry(processName: 'api' | 'worker'): void {
  const dsn = process.env.SENTRY_DSN;
  if (!dsn) return;
  Sentry.init({
    dsn,
    environment: process.env.NODE_ENV ?? 'development',
    serverName: processName,
    // Collect as little as possible; beforeSend scrubs whatever is left.
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpBodies: [],
      urlQueryParams: false,
      httpHeaders: { deny: SECRET_HEADERS },
    },
    tracesSampleRate: 0,
    beforeSend: (event) => scrubEvent(event),
    beforeBreadcrumb: (crumb) => scrubBreadcrumb(crumb),
  });
}

/** Reports an unexpected error. A no-op when Sentry is not initialised. */
export function reportError(error: unknown): void {
  Sentry.captureException(error);
}
