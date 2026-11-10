import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const HEX_RE = /^(?:[0-9a-fA-F]{2})+$/;

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

/** Constant-time comparison of two hex digests. */
export function safeEqualHex(a: string, b: string): boolean {
  // Buffer.from(.., 'hex') silently stops at the first bad character, so check the whole string first.
  if (!HEX_RE.test(a) || !HEX_RE.test(b)) return false;
  const left = Buffer.from(a, 'hex');
  const right = Buffer.from(b, 'hex');
  return left.length === right.length && left.length > 0 && timingSafeEqual(left, right);
}

export function randomHex(bytes: number): string {
  return randomBytes(bytes).toString('hex');
}

export function randomToken(bytes: number): string {
  return randomBytes(bytes).toString('base64url');
}

const ORDER_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I

/** Uppercase reference, safe to show customers and pass to UPI as `tr`. */
export function randomReference(length: number): string {
  const bytes = randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) out += ORDER_ALPHABET[bytes[i] % ORDER_ALPHABET.length];
  return out;
}
