import { blockedAddressReason } from './ip-policy';
import { checkWebhookUrl, type WebhookUrlOptions } from './webhook-url';

describe('blockedAddressReason', () => {
  it.each([
    '127.0.0.1',
    '127.5.5.5',
    '10.0.0.1',
    '10.255.255.255',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.169.254',
    '169.254.0.1',
    '100.64.0.1',
    '100.127.255.255',
    '0.0.0.0',
    '0.1.2.3',
    '224.0.0.1',
    '239.255.255.255',
    '240.0.0.1',
    '255.255.255.255',
    '192.0.2.1',
    '198.18.0.1',
    '::',
    '::1',
    '0:0:0:0:0:0:0:1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:10.0.0.1',
    '::ffff:169.254.169.254',
    '0:0:0:0:0:ffff:192.168.0.1',
    'fe80::1',
    'febf::1',
    'fc00::1',
    'fd12:3456:789a::1',
    'ff02::1',
    '64:ff9b::7f00:1',
    '64:ff9b::a9fe:a9fe',
    '2002:7f00:1::',
    '2002:a00:1::',
    '2001:db8::1',
    '2001::1',
    '::10.0.0.1',
    'not-an-ip',
    '',
    '1.2.3',
    '256.1.1.1',
  ])('refuses %s', (address) => {
    expect(blockedAddressReason(address)).not.toBeNull();
  });

  it.each([
    '8.8.8.8',
    '1.1.1.1',
    '93.184.216.34',
    '172.15.255.255',
    '172.32.0.1',
    '100.63.255.255',
    '100.128.0.1',
    '169.253.1.1',
    '2606:4700:4700::1111',
    '2a00:1450:4001::200e',
    '::ffff:8.8.8.8',
    '64:ff9b::808:808',
  ])('allows the public address %s', (address) => {
    expect(blockedAddressReason(address)).toBeNull();
  });

  it('names the reason', () => {
    expect(blockedAddressReason('169.254.169.254')).toBe('link_local');
    expect(blockedAddressReason('10.1.1.1')).toBe('private');
    expect(blockedAddressReason('100.64.0.1')).toBe('cgnat');
    expect(blockedAddressReason('::ffff:127.0.0.1')).toBe('loopback');
  });

  it('allowLoopback lets only loopback through', () => {
    const allow = { allowLoopback: true };
    expect(blockedAddressReason('127.0.0.1', allow)).toBeNull();
    expect(blockedAddressReason('::1', allow)).toBeNull();
    expect(blockedAddressReason('::ffff:127.0.0.1', allow)).toBeNull();
    expect(blockedAddressReason('10.0.0.1', allow)).not.toBeNull();
    expect(blockedAddressReason('169.254.169.254', allow)).not.toBeNull();
    expect(blockedAddressReason('::', allow)).not.toBeNull();
  });
});

describe('checkWebhookUrl', () => {
  const production: WebhookUrlOptions = { production: true, allowInsecure: false };
  const productionWithFlag: WebhookUrlOptions = { production: true, allowInsecure: true };
  const insecure: WebhookUrlOptions = { production: false, allowInsecure: true };
  const normal: WebhookUrlOptions = { production: false, allowInsecure: false };

  const ok = (raw: string, options: WebhookUrlOptions) => checkWebhookUrl(raw, options).ok;

  it('accepts a normal https URL', () => {
    expect(ok('https://hooks.example.com/webhooks/upi?x=1', production)).toBe(true);
    expect(ok('https://hooks.example.com:443/x', production)).toBe(true);
    expect(ok('https://8.8.8.8/x', production)).toBe(true);
  });

  it.each([
    'http://hooks.example.com/x',
    'https://hooks.example.com:8443/x',
    'https://user:secret@hooks.example.com/x',
    'https://localhost/x',
    'https://app.localhost/x',
    'https://127.0.0.1/x',
    'https://10.0.0.5/x',
    'https://192.168.1.10/x',
    'https://169.254.169.254/latest/meta-data',
    'https://[::1]/x',
    'https://[::ffff:127.0.0.1]/x',
    'https://[fe80::1]/x',
    'https://2130706433/x', // 127.0.0.1 as one number
    'https://0x7f.1/x', // 127.0.0.1 in hex
    'https://0177.0.0.1/x', // 127.0.0.1 in octal
    'https://intranet/x',
    'https://db.internal/x',
    'https://printer.local/x',
    'ftp://hooks.example.com/x',
    'javascript:alert(1)',
    'not a url',
    '',
    `https://hooks.example.com/${'a'.repeat(2100)}`,
  ])('refuses %s in production', (raw) => {
    expect(ok(raw, production)).toBe(false);
  });

  it('the insecure flag is ignored in production', () => {
    expect(ok('http://hooks.example.com/x', productionWithFlag)).toBe(false);
    expect(ok('https://localhost/x', productionWithFlag)).toBe(false);
    expect(ok('https://127.0.0.1/x', productionWithFlag)).toBe(false);
    expect(ok('https://hooks.example.com:8443/x', productionWithFlag)).toBe(false);
  });

  it('outside production without the flag it is as strict as production for http, localhost and private addresses', () => {
    expect(ok('http://hooks.example.com/x', normal)).toBe(false);
    expect(ok('https://localhost/x', normal)).toBe(false);
    expect(ok('https://10.0.0.1/x', normal)).toBe(false);
  });

  it('with the flag outside production: http, any port and loopback only', () => {
    expect(ok('http://localhost:4010/hook', insecure)).toBe(true);
    expect(ok('http://127.0.0.1:9999/hook', insecure)).toBe(true);
    expect(ok('http://[::1]:9999/hook', insecure)).toBe(true);
    expect(ok('http://hooks.example.com/x', insecure)).toBe(true);
    // Still refused: metadata and private networks, and credentials in the URL.
    expect(ok('http://169.254.169.254/x', insecure)).toBe(false);
    expect(ok('http://10.0.0.5:80/x', insecure)).toBe(false);
    expect(ok('http://user:pw@localhost:4010/x', insecure)).toBe(false);
  });
});
