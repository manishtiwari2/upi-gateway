import { paytmChecksum, paytmParamsString, verifyPaytmChecksum } from './paytm-checksum';

// Vectors produced by Paytm's own `paytmchecksum` 1.5.0 (calculateChecksum with a fixed salt).
const KEY = 'abcdefghijklmnop';
const VECTORS = [
  {
    text: '{"mid":"TESTMID0000000000001","orderId":"ORD1234567890ABCDEF"}',
    salt: 'Ab1+',
    checksum:
      'UIOAepKVpCWAcT+lHbaqZiqRARRCvqD7ql9P/G/tetiv1waSRvUQCWMyszZFYbWx99/4ldu47icXZsQMU4KgJcFjkRx3uK/ZsXBF2iPWaJM=',
  },
  {
    text: '{"body":"x","txnAmount":{"value":"249.50","currency":"INR"},"orderId":"ORDX"}',
    salt: 'q/9Z',
    checksum:
      'gP7WgtyXfCnH/ajL+YiqrYVpMM4pSkUC8+lobML/LJFhVKgpZNXfTRlVSeVNqTTt2EKiWskY31oGsGi+4AXIVcF5d/zQ6ej8TBoz8AkxKxY=',
  },
  {
    text: '|TESTMID0000000000001|ORDX|TXN_SUCCESS|249.50',
    salt: 'zZ09',
    checksum:
      'mm23jV8vMESbYqF8xPg897qb5leaCuyNiTCom5d0ZbVL7EOxK37lbvbbyESG5jzyrtT5+bRK0uxQpcPciPZ6UZxIx03fWe7R/F8J/pTLlNI=',
  },
];

describe('Paytm checksum', () => {
  it.each(VECTORS)('produces the same checksum as the official utility', ({ text, salt, checksum }) => {
    expect(paytmChecksum(text, KEY, salt)).toBe(checksum);
  });

  it.each(VECTORS)('verifies checksums made by the official utility', ({ text, checksum }) => {
    expect(verifyPaytmChecksum(text, KEY, checksum)).toBe(true);
  });

  it('round-trips with a random salt, and uses a different salt each time', () => {
    const a = paytmChecksum('{"mid":"M"}', KEY);
    const b = paytmChecksum('{"mid":"M"}', KEY);
    expect(a).not.toBe(b);
    expect(verifyPaytmChecksum('{"mid":"M"}', KEY, a)).toBe(true);
    expect(verifyPaytmChecksum('{"mid":"M"}', KEY, b)).toBe(true);
  });

  it('rejects changed text, a wrong key and malformed checksums', () => {
    const { text, checksum } = VECTORS[0];
    expect(verifyPaytmChecksum(`${text} `, KEY, checksum)).toBe(false);
    expect(verifyPaytmChecksum(text, 'ponmlkjihgfedcba', checksum)).toBe(false);
    expect(verifyPaytmChecksum(text, KEY, '')).toBe(false);
    expect(verifyPaytmChecksum(text, KEY, 'not base64!!')).toBe(false);
    expect(verifyPaytmChecksum(text, KEY, checksum.slice(0, -8))).toBe(false);
    expect(verifyPaytmChecksum(text, 'short', checksum)).toBe(false);
  });

  it('requires a 16-character merchant key to sign', () => {
    expect(() => paytmChecksum('x', 'too-short')).toThrow('16 characters');
  });

  it('builds the form-parameter text like the official utility (sorted by name, null as empty)', () => {
    expect(
      paytmParamsString({
        MID: 'TESTMID0000000000001',
        ORDERID: 'ORDX',
        STATUS: 'TXN_SUCCESS',
        TXNAMOUNT: '249.50',
        BANKTXNID: 'null',
      }),
    ).toBe('|TESTMID0000000000001|ORDX|TXN_SUCCESS|249.50');
    expect(paytmParamsString({ B: 'b', A: 'a', C: '' })).toBe('a|b|');
  });
});
