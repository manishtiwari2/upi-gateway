import { randomUUID } from 'node:crypto';

/** What we accept from a caller's X-Request-Id: short, printable, no spaces. Anything else is replaced. */
const VALID_REQUEST_ID = /^[A-Za-z0-9._:-]{8,128}$/;

/** The caller's X-Request-Id when it looks safe (so their logs and ours line up), otherwise a new UUID. */
export function requestIdFrom(header: string | string[] | undefined): string {
  const value = Array.isArray(header) ? header[0] : header;
  return value && VALID_REQUEST_ID.test(value) ? value : randomUUID();
}
