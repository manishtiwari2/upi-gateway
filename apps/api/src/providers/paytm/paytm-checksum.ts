/**
 * Paytm's request/response signature ("checksum").
 *
 * Source: Paytm's official `paytmchecksum` utility (npm, v1.5.0), which the docs at
 * https://business.paytm.com/docs/checksum-implementation tell integrators to use. The docs page itself only
 * says "SHA256 and AES128"; the exact steps below are those of the official utility's source:
 *
 *   1. The text to sign is either the JSON string of the request `body`, or, for form parameters, the
 *      parameter values sorted by parameter name and joined with "|" (null or "null" become "").
 *   2. A 4-character salt is made from 3 random bytes, base64 encoded.
 *   3. hash = SHA-256 hex of `<text>|<salt>`, followed by the salt.
 *   4. checksum = AES-128-CBC of that hash with the 16-byte merchant key and the fixed IV below, base64.
 *
 * Verification decrypts the checksum, takes the last 4 characters as the salt and recomputes the hash.
 * Tests compare against values produced by the official utility itself.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const IV = Buffer.from('@@@@&&&&####$$$$', 'utf8');
const KEY_BYTES = 16;

function keyBuffer(merchantKey: string): Buffer {
  const key = Buffer.from(merchantKey, 'utf8');
  if (key.length !== KEY_BYTES) throw new Error('Paytm merchant key must be 16 characters.');
  return key;
}

/** Form-style parameters to the text that gets signed. */
export function paytmParamsString(params: Record<string, string | null | undefined>): string {
  return Object.keys(params)
    .sort()
    .map((name) => {
      const value = params[name];
      return value === null || value === undefined || value.toLowerCase() === 'null' ? '' : value;
    })
    .join('|');
}

function hashWithSalt(text: string, salt: string): string {
  return createHash('sha256').update(`${text}|${salt}`).digest('hex') + salt;
}

/** `salt` is only passed in tests; normally a fresh random one is used. */
export function paytmChecksum(
  text: string,
  merchantKey: string,
  salt: string = randomBytes(3).toString('base64'),
): string {
  const cipher = createCipheriv('aes-128-cbc', keyBuffer(merchantKey), IV);
  return Buffer.concat([cipher.update(hashWithSalt(text, salt), 'utf8'), cipher.final()]).toString('base64');
}

/** True only if the checksum was made from exactly this text with this key. Never throws. */
export function verifyPaytmChecksum(text: string, merchantKey: string, checksum: string): boolean {
  try {
    const decipher = createDecipheriv('aes-128-cbc', keyBuffer(merchantKey), IV);
    const hash = Buffer.concat([decipher.update(checksum, 'base64'), decipher.final()]).toString('utf8');
    const expected = Buffer.from(hashWithSalt(text, hash.slice(-4)), 'utf8');
    const actual = Buffer.from(hash, 'utf8');
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}
