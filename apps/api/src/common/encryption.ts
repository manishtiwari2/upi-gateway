import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * AES-256-GCM for small JSON values (provider credentials).
 * Stored format: `v1:<iv>:<tag>:<ciphertext>`, each part base64.
 * A fresh random 12-byte IV is used for every encryption.
 */
const VERSION = 'v1';
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** Parses the base64 key from `CREDENTIALS_ENCRYPTION_KEY`. Throws a clear error if it is unusable. */
export function parseEncryptionKey(raw: string | undefined): Buffer {
  const value = raw?.trim();
  if (!value) {
    throw new Error(
      "CREDENTIALS_ENCRYPTION_KEY is not set. Generate one with: node -e \"console.log(require('crypto').randomBytes(32).toString('base64'))\"",
    );
  }
  const key = Buffer.from(value, 'base64');
  if (key.length !== KEY_BYTES) {
    throw new Error(
      `CREDENTIALS_ENCRYPTION_KEY must be ${KEY_BYTES} bytes encoded as base64 (got ${key.length} bytes).`,
    );
  }
  return key;
}

export function encryptJson(value: unknown, key: Buffer): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv.toString('base64'), tag.toString('base64'), ciphertext.toString('base64')].join(':');
}

/** Throws if the payload is malformed, was tampered with, or the key is wrong. */
export function decryptJson<T>(payload: string, key: Buffer): T {
  const parts = payload.split(':');
  if (parts.length !== 4 || parts[0] !== VERSION) throw new Error('Unsupported encrypted payload format.');
  const [, iv, tag, ciphertext] = parts.map((part, index) =>
    index === 0 ? Buffer.alloc(0) : Buffer.from(part, 'base64'),
  );
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) throw new Error('Invalid encrypted payload.');
  const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return JSON.parse(plaintext.toString('utf8')) as T;
}
