import { randomUUID } from 'node:crypto';

/** A fresh key per logical create call. Reused on that call's retries, so a retry never makes a second order. */
export function newIdempotencyKey(): string {
  return `sdk-${randomUUID()}`;
}
