import { SmartUpi } from '../src';
import { environmentFromKeys } from '../src/environment';
import { DEFAULT_RETRY, isRetryableStatus, retryDelayMs } from '../src/retry';

describe('environment from the key prefix', () => {
  it('maps test_ to sandbox and live_ to live', () => {
    expect(environmentFromKeys('test_a', 'sk_test_b')).toBe('sandbox');
    expect(environmentFromKeys('live_a', 'sk_live_b')).toBe('live');
  });

  it('rejects unknown prefixes and mixed environments', () => {
    expect(() => environmentFromKeys('abc', 'sk_test_b')).toThrow(TypeError);
    expect(() => environmentFromKeys('test_a', 'sk_live_b')).toThrow(/sk_test_/);
    expect(() => environmentFromKeys('live_a', 'sk_test_b')).toThrow(/sk_live_/);
  });

  it('is exposed on the client', () => {
    const client = new SmartUpi({
      apiKey: 'live_a',
      apiSecret: 'sk_live_b',
      baseUrl: 'https://x.test',
      fetch: jest.fn(),
    });
    expect(client.environment).toBe('live');
  });

  it('requires baseUrl', () => {
    expect(() => new SmartUpi({ apiKey: 'test_a', apiSecret: 'sk_test_b', baseUrl: '' })).toThrow(/baseUrl/);
  });
});

describe('retry policy', () => {
  it('retries only 429 and 5xx', () => {
    expect([429, 500, 502, 503].every(isRetryableStatus)).toBe(true);
    expect([400, 401, 403, 404, 409, 422].some(isRetryableStatus)).toBe(false);
  });

  it('backs off exponentially with jitter under the cap', () => {
    expect(retryDelayMs(0, DEFAULT_RETRY, null, () => 1)).toBe(500);
    expect(retryDelayMs(2, DEFAULT_RETRY, null, () => 1)).toBe(2000);
    expect(retryDelayMs(10, DEFAULT_RETRY, null, () => 1)).toBe(DEFAULT_RETRY.maxDelayMs);
    expect(retryDelayMs(3, DEFAULT_RETRY, null, () => 0)).toBe(0);
  });

  it('waits at least Retry-After, but never past the cap', () => {
    expect(retryDelayMs(0, DEFAULT_RETRY, 3000, () => 0)).toBe(3000);
    expect(retryDelayMs(0, DEFAULT_RETRY, 60_000, () => 0)).toBe(DEFAULT_RETRY.maxDelayMs);
  });
});
