import { safeEqualHex, sha256Hex } from './crypto';

describe('safeEqualHex', () => {
  const digest = sha256Hex('user:pass');

  it('accepts the same digest (any letter case)', () => {
    expect(safeEqualHex(digest, digest)).toBe(true);
    expect(safeEqualHex(digest.toUpperCase(), digest)).toBe(true);
  });

  it('rejects different, short, empty and non-hex values', () => {
    expect(safeEqualHex(sha256Hex('user:other'), digest)).toBe(false);
    expect(safeEqualHex(digest.slice(0, 62), digest)).toBe(false);
    expect(safeEqualHex('', digest)).toBe(false);
    expect(safeEqualHex('not-hex', digest)).toBe(false);
  });

  it('rejects a correct digest followed by junk (Buffer would ignore the junk)', () => {
    expect(safeEqualHex(`${digest}zz`, digest)).toBe(false);
    expect(safeEqualHex(`${digest} `, digest)).toBe(false);
  });
});
