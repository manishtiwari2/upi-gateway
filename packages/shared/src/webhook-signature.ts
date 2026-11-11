/**
 * Webhook signing and verification (Stripe-style). Node only: import from `@upi/shared/dist/webhook-signature`,
 * not from the package root, so browser bundles never pull in `node:crypto`.
 *
 * Header: `Webhook-Signature: t=<unix seconds>,v1=<hex>[,v1=<hex>]`
 * where v1 = hex(HMAC-SHA256(secret, "<t>.<raw body>")). The secret is used exactly as shown to the merchant
 * (including the `whsec_` prefix). During a secret rotation two `v1=` values are sent; any one match is enough.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

export const WEBHOOK_SIGNATURE_HEADER = 'webhook-signature';
export const WEBHOOK_DEFAULT_TOLERANCE_SEC = 300;
const MAX_V1_VALUES = 5;
const HEX_SHA256 = /^[0-9a-f]{64}$/;

type HeaderValue = string | string[] | undefined;
export type WebhookHeaders = Record<string, HeaderValue> | Headers;

/** hex HMAC-SHA256(secret, "<timestamp>.<rawBody>"). */
export function computeWebhookSignature(
  secret: string,
  timestamp: number | string,
  rawBody: string | Uint8Array,
): string {
  return createHmac('sha256', secret).update(`${timestamp}.`).update(rawBody).digest('hex');
}

/** Builds the header value. One `v1=` per secret (pass two while a rotation overlap is open). */
export function buildWebhookSignatureHeader(
  secrets: string[],
  timestamp: number,
  rawBody: string | Uint8Array,
): string {
  if (secrets.length === 0) throw new Error('At least one secret is required to sign a webhook.');
  const signatures = secrets.map((secret) => `v1=${computeWebhookSignature(secret, timestamp, rawBody)}`);
  return [`t=${timestamp}`, ...signatures].join(',');
}

function readHeader(headers: WebhookHeaders, name: string): string | undefined {
  if (typeof Headers !== 'undefined' && headers instanceof Headers) return headers.get(name) ?? undefined;
  const record = headers as Record<string, HeaderValue>;
  for (const key of Object.keys(record)) {
    if (key.toLowerCase() !== name) continue;
    const value = record[key];
    return Array.isArray(value) ? value.join(',') : value;
  }
  return undefined;
}

/** Splits `t=…,v1=…,v1=…`. Returns null when the header is malformed. */
export function parseWebhookSignatureHeader(value: string): { timestamp: number; signatures: string[] } | null {
  let timestamp: number | null = null;
  const signatures: string[] = [];
  for (const part of value.split(',')) {
    const index = part.indexOf('=');
    if (index < 1) return null;
    const key = part.slice(0, index).trim();
    const val = part.slice(index + 1).trim();
    if (key === 't') {
      if (timestamp !== null || !/^\d{1,12}$/.test(val)) return null;
      timestamp = Number(val);
    } else if (key === 'v1') {
      if (!HEX_SHA256.test(val)) return null;
      signatures.push(val);
    }
    // Unknown keys (a future v2=) are ignored on purpose.
  }
  if (timestamp === null || signatures.length === 0 || signatures.length > MAX_V1_VALUES) return null;
  return { timestamp, signatures };
}

/**
 * True only if the timestamp is within `toleranceSec` of now AND at least one `v1` matches the HMAC of the raw
 * body under at least one of `secrets`. Pass the body bytes exactly as received (before any JSON parsing).
 * Never throws on bad input: anything unexpected is simply `false`.
 */
export function verifyWebhookSignature(
  rawBody: string | Uint8Array,
  headers: WebhookHeaders,
  secrets: string[],
  toleranceSec: number = WEBHOOK_DEFAULT_TOLERANCE_SEC,
  nowSec: number = Math.floor(Date.now() / 1000),
): boolean {
  try {
    const header = readHeader(headers, WEBHOOK_SIGNATURE_HEADER);
    if (!header || secrets.length === 0) return false;
    const parsed = parseWebhookSignatureHeader(header);
    if (!parsed) return false;
    if (Math.abs(nowSec - parsed.timestamp) > toleranceSec) return false;

    // Check every pair (no early exit) so timing does not reveal which secret or value matched.
    let matched = false;
    for (const secret of secrets) {
      const expected = Buffer.from(computeWebhookSignature(secret, parsed.timestamp, rawBody), 'hex');
      for (const candidate of parsed.signatures) {
        if (timingSafeEqual(expected, Buffer.from(candidate, 'hex'))) matched = true;
      }
    }
    return matched;
  } catch {
    return false;
  }
}
