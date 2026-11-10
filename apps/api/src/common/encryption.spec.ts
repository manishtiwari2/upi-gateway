import { randomBytes } from 'node:crypto';
import { decryptJson, encryptJson, parseEncryptionKey } from './encryption';

const key = () => randomBytes(32);

describe('encryption', () => {
  it('round-trips JSON', () => {
    const k = key();
    const value = { client_id: 'abc', nested: { n: 1 }, list: ['x'] };
    expect(decryptJson(encryptJson(value, k), k)).toEqual(value);
  });

  it('uses a fresh IV each time and the v1 format', () => {
    const k = key();
    const a = encryptJson({ a: 1 }, k);
    const b = encryptJson({ a: 1 }, k);
    expect(a).not.toEqual(b);
    expect(a.split(':')).toHaveLength(4);
    expect(a.startsWith('v1:')).toBe(true);
  });

  it('does not contain the plaintext', () => {
    expect(encryptJson({ secret: 'super-secret-value' }, key())).not.toContain('super-secret-value');
  });

  it('rejects a tampered ciphertext, tag or IV', () => {
    const k = key();
    const [v, iv, tag, data] = encryptJson({ a: 'b' }, k).split(':');
    const flip = (value: string) => {
      const buf = Buffer.from(value, 'base64');
      buf[0] ^= 0xff;
      return buf.toString('base64');
    };
    expect(() => decryptJson([v, iv, tag, flip(data)].join(':'), k)).toThrow();
    expect(() => decryptJson([v, iv, flip(tag), data].join(':'), k)).toThrow();
    expect(() => decryptJson([v, flip(iv), tag, data].join(':'), k)).toThrow();
  });

  it('rejects an authentication tag of the wrong length', () => {
    const k = key();
    const [v, iv, tag, data] = encryptJson({ a: 'b' }, k).split(':');
    const short = Buffer.from(tag, 'base64').subarray(0, 8).toString('base64');
    expect(() => decryptJson([v, iv, short, data].join(':'), k)).toThrow('Invalid encrypted payload');
  });

  it('rejects the wrong key', () => {
    expect(() => decryptJson(encryptJson({ a: 1 }, key()), key())).toThrow();
  });

  it('rejects unknown formats', () => {
    expect(() => decryptJson('v2:a:b:c', key())).toThrow('Unsupported');
    expect(() => decryptJson('garbage', key())).toThrow('Unsupported');
  });

  it('validates the configured key', () => {
    expect(() => parseEncryptionKey(undefined)).toThrow('not set');
    expect(() => parseEncryptionKey('   ')).toThrow('not set');
    expect(() => parseEncryptionKey(randomBytes(16).toString('base64'))).toThrow('32 bytes');
    expect(parseEncryptionKey(randomBytes(32).toString('base64'))).toHaveLength(32);
  });
});
