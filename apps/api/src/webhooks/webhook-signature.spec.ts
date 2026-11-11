import {
  buildWebhookSignatureHeader,
  computeWebhookSignature,
  parseWebhookSignatureHeader,
  verifyWebhookSignature,
} from '@upi/shared/dist/webhook-signature';

const SECRET = 'whsec_testsecret_one';
const OTHER = 'whsec_testsecret_two';
const NOW = 1_800_000_000;
const BODY = '{"id":"evt_1","type":"order.paid","data":{"order":{"order_no":"ORD1"}}}';

function signed(secrets: string[] = [SECRET], ts = NOW, body = BODY) {
  return { 'Webhook-Signature': buildWebhookSignatureHeader(secrets, ts, body) };
}

describe('webhook signature', () => {
  it('accepts a correctly signed body', () => {
    expect(verifyWebhookSignature(BODY, signed(), [SECRET], 300, NOW)).toBe(true);
  });

  it('accepts bytes (Buffer) as well as a string, and any header name case', () => {
    const headers = { 'webhook-signature': signed()['Webhook-Signature'] };
    expect(verifyWebhookSignature(Buffer.from(BODY), headers, [SECRET], 300, NOW)).toBe(true);
  });

  it('accepts a Fetch Headers object', () => {
    const headers = new Headers(signed());
    expect(verifyWebhookSignature(BODY, headers, [SECRET], 300, NOW)).toBe(true);
  });

  it('rejects a tampered body', () => {
    expect(verifyWebhookSignature(BODY.replace('ORD1', 'ORD2'), signed(), [SECRET], 300, NOW)).toBe(false);
    expect(verifyWebhookSignature(`${BODY} `, signed(), [SECRET], 300, NOW)).toBe(false);
  });

  it('rejects a wrong secret and an empty secret list', () => {
    expect(verifyWebhookSignature(BODY, signed(), [OTHER], 300, NOW)).toBe(false);
    expect(verifyWebhookSignature(BODY, signed(), [], 300, NOW)).toBe(false);
  });

  it('rejects an old or future timestamp, accepts the edge of the tolerance', () => {
    expect(verifyWebhookSignature(BODY, signed([SECRET], NOW - 301), [SECRET], 300, NOW)).toBe(false);
    expect(verifyWebhookSignature(BODY, signed([SECRET], NOW + 301), [SECRET], 300, NOW)).toBe(false);
    expect(verifyWebhookSignature(BODY, signed([SECRET], NOW - 300), [SECRET], 300, NOW)).toBe(true);
  });

  it('rejects when the timestamp in the header was changed after signing', () => {
    const header = signed()['Webhook-Signature'].replace(`t=${NOW}`, `t=${NOW + 1}`);
    expect(verifyWebhookSignature(BODY, { 'Webhook-Signature': header }, [SECRET], 300, NOW)).toBe(false);
  });

  it('with two v1 values, either secret verifies (rotation overlap)', () => {
    const headers = signed([SECRET, OTHER]);
    expect(headers['Webhook-Signature'].match(/v1=/g)).toHaveLength(2);
    expect(verifyWebhookSignature(BODY, headers, [SECRET], 300, NOW)).toBe(true);
    expect(verifyWebhookSignature(BODY, headers, [OTHER], 300, NOW)).toBe(true);
    expect(verifyWebhookSignature(BODY, headers, ['whsec_nope'], 300, NOW)).toBe(false);
  });

  it('accepts a receiver that holds both the new and the old secret', () => {
    expect(verifyWebhookSignature(BODY, signed([OTHER]), [SECRET, OTHER], 300, NOW)).toBe(true);
  });

  it.each([
    ['missing header', {}],
    ['empty header', { 'Webhook-Signature': '' }],
    ['no timestamp', { 'Webhook-Signature': `v1=${'a'.repeat(64)}` }],
    ['no v1', { 'Webhook-Signature': `t=${NOW}` }],
    ['v1 not hex', { 'Webhook-Signature': `t=${NOW},v1=${'z'.repeat(64)}` }],
    ['v1 too short', { 'Webhook-Signature': `t=${NOW},v1=abcd` }],
    ['timestamp not a number', { 'Webhook-Signature': `t=abc,v1=${'a'.repeat(64)}` }],
    ['two timestamps', { 'Webhook-Signature': `t=${NOW},t=${NOW},v1=${'a'.repeat(64)}` }],
    ['garbage', { 'Webhook-Signature': 'hello world' }],
    [
      'too many v1 values',
      {
        'Webhook-Signature': `t=${NOW},${Array(6)
          .fill(`v1=${'a'.repeat(64)}`)
          .join(',')}`,
      },
    ],
  ])('rejects a malformed header: %s', (_name, headers) => {
    expect(verifyWebhookSignature(BODY, headers, [SECRET], 300, NOW)).toBe(false);
  });

  it('ignores unknown keys such as a future v2', () => {
    const base = signed()['Webhook-Signature'];
    const header = `${base},v2=${'b'.repeat(64)}`;
    expect(verifyWebhookSignature(BODY, { 'Webhook-Signature': header }, [SECRET], 300, NOW)).toBe(true);
  });

  it('is deterministic and signs "<ts>.<body>"', () => {
    const a = computeWebhookSignature(SECRET, NOW, BODY);
    expect(a).toBe(computeWebhookSignature(SECRET, NOW, BODY));
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).not.toBe(computeWebhookSignature(SECRET, NOW + 1, BODY));
    expect(parseWebhookSignatureHeader(`t=${NOW},v1=${a}`)).toEqual({ timestamp: NOW, signatures: [a] });
  });

  it('refuses to sign without a secret', () => {
    expect(() => buildWebhookSignatureHeader([], NOW, BODY)).toThrow();
  });
});
