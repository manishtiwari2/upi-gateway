import { redactUrl } from './redact-url';

describe('redactUrl', () => {
  it('hides the invite token but keeps the accept route', () => {
    expect(redactUrl('/v1/auth/invites/abcDEF123_secret')).toBe('/v1/auth/invites/[REDACTED]');
    expect(redactUrl('/v1/auth/invites/accept')).toBe('/v1/auth/invites/accept');
  });

  it('hides the provider callback token', () => {
    expect(redactUrl('/v1/callbacks/razorpay/tok_123456')).toBe('/v1/callbacks/razorpay/[REDACTED]');
  });

  it('replaces any query string and keeps other paths', () => {
    expect(redactUrl('/v1/orders?status=paid&cursor=x')).toBe('/v1/orders?[REDACTED]');
    expect(redactUrl('/v1/orders/ORD123')).toBe('/v1/orders/ORD123');
  });

  it('handles absolute URLs from Sentry', () => {
    expect(redactUrl('https://api.example.com/v1/auth/invites/secret?x=1')).toBe(
      'https://api.example.com/v1/auth/invites/[REDACTED]?[REDACTED]',
    );
  });

  it('treats a missing URL as empty', () => {
    expect(redactUrl(undefined)).toBe('');
  });
});
