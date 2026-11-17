import { SmartUpi, type SmartUpiOptions } from '../src';

export const KEYS = { apiKey: 'test_key123', apiSecret: 'sk_test_secret123' };
export const BASE_URL = 'https://api.smartupi.test';

export function jsonResponse(status: number, body?: unknown, headers: Record<string, string> = {}): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

export interface Call {
  url: string;
  init: RequestInit;
}

/** A fetch that answers with `replies` in order (an Error means a network failure) and records each call. */
export function mockFetch(...replies: (Response | Error)[]) {
  const calls: Call[] = [];
  const fetchMock = jest.fn((url: string | URL | Request, init: RequestInit = {}) => {
    calls.push({ url: url instanceof Request ? url.url : url.toString(), init });
    const reply = replies.shift();
    if (!reply) return Promise.reject(new Error('mockFetch: no reply left'));
    return reply instanceof Error ? Promise.reject(reply) : Promise.resolve(reply);
  });
  return { fetch: fetchMock as unknown as typeof fetch, calls };
}

export function header(call: Call, name: string): string | undefined {
  return (call.init.headers as Record<string, string> | undefined)?.[name];
}

/** A client with tiny backoff so retry tests run fast. */
export function makeClient(fetchImpl: typeof fetch, options: Partial<SmartUpiOptions> = {}): SmartUpi {
  return new SmartUpi({
    ...KEYS,
    baseUrl: BASE_URL,
    fetch: fetchImpl,
    retry: { baseDelayMs: 1, maxDelayMs: 2 },
    ...options,
  });
}
