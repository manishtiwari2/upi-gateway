import {
  AuthenticationError,
  ConnectionError,
  NotFoundError,
  RateLimitError,
  ServerError,
  TimeoutError,
  ValidationError,
} from '../src';
import { BASE_URL, header, jsonResponse, KEYS, makeClient, mockFetch } from './helpers';

const ORDER = { order_no: 'TSTABC', status: 'pending' };

describe('HTTP behaviour', () => {
  it('sends the auth headers, JSON and the /v1 prefix', async () => {
    const { fetch, calls } = mockFetch(jsonResponse(200, ORDER));
    await makeClient(fetch).orders.get('TSTABC');

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`${BASE_URL}/v1/orders/TSTABC`);
    expect(calls[0]!.init.method).toBe('GET');
    expect(header(calls[0]!, 'X-Api-Key')).toBe(KEYS.apiKey);
    expect(header(calls[0]!, 'X-Api-Secret')).toBe(KEYS.apiSecret);
    expect(header(calls[0]!, 'User-Agent')).toMatch(/^smartupi-node\//);
  });

  it('retries a read on 5xx and 429, then succeeds', async () => {
    const { fetch, calls } = mockFetch(
      jsonResponse(502, { message: 'Bad gateway' }),
      jsonResponse(429, { message: 'Too Many Requests' }),
      jsonResponse(200, ORDER),
    );
    await expect(makeClient(fetch).orders.get('TSTABC')).resolves.toEqual(ORDER);
    expect(calls).toHaveLength(3);
  });

  it('retries a network error', async () => {
    const { fetch, calls } = mockFetch(new TypeError('fetch failed'), jsonResponse(200, ORDER));
    await expect(makeClient(fetch).orders.get('TSTABC')).resolves.toEqual(ORDER);
    expect(calls).toHaveLength(2);
  });

  it('gives up after maxRetries with the last error', async () => {
    const { fetch, calls } = mockFetch(
      jsonResponse(500, { message: 'a' }),
      jsonResponse(500, { message: 'b' }),
      jsonResponse(500, { message: 'c' }),
    );
    await expect(makeClient(fetch, { maxRetries: 2 }).orders.get('TSTABC')).rejects.toMatchObject({
      message: 'c',
      status: 500,
    });
    expect(calls).toHaveLength(3);
  });

  it('does not retry other 4xx answers', async () => {
    const { fetch, calls } = mockFetch(
      jsonResponse(404, { statusCode: 404, message: 'Order not found.', error: 'Not Found' }),
    );
    await expect(makeClient(fetch).orders.get('nope')).rejects.toBeInstanceOf(NotFoundError);
    expect(calls).toHaveLength(1);
  });

  it('never retries cancel', async () => {
    const { fetch, calls } = mockFetch(jsonResponse(503, { message: 'down' }));
    await expect(makeClient(fetch).orders.cancel('TSTABC')).rejects.toBeInstanceOf(ServerError);
    expect(calls).toHaveLength(1);
  });

  it('maps statuses to error classes with status, code and request id', async () => {
    const { fetch } = mockFetch(
      jsonResponse(
        400,
        { message: 'Validation failed', errors: [{ field: 'amount', message: 'bad' }] },
        { 'x-request-id': 'req_1' },
      ),
      jsonResponse(401, { message: 'Invalid API key or secret.' }),
      jsonResponse(409, { message: 'client_order_id has already been used.' }),
    );
    const client = makeClient(fetch, { maxRetries: 0 });

    const validation = await client.orders.create({ amount: 'x', client_order_id: '1' }).catch((e: unknown) => e);
    expect(validation).toBeInstanceOf(ValidationError);
    expect(validation).toMatchObject({
      status: 400,
      code: 'validation_error',
      requestId: 'req_1',
      errors: [{ field: 'amount', message: 'bad' }],
    });

    await expect(client.orders.get('a')).rejects.toBeInstanceOf(AuthenticationError);
    await expect(client.orders.create({ amount: '1.00', client_order_id: '1' })).rejects.toMatchObject({
      code: 'conflict',
    });
  });

  it('reads Retry-After on 429', async () => {
    const { fetch } = mockFetch(jsonResponse(429, { message: 'Too Many Requests' }, { 'retry-after': '3' }));
    const error = await makeClient(fetch, { maxRetries: 0 })
      .orders.get('a')
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RateLimitError);
    expect((error as RateLimitError).retryAfterMs).toBe(3000);
  });

  it('turns a network failure into ConnectionError', async () => {
    const { fetch } = mockFetch(new TypeError('fetch failed'));
    await expect(makeClient(fetch, { maxRetries: 0 }).orders.get('a')).rejects.toBeInstanceOf(ConnectionError);
  });

  it('times out a slow answer', async () => {
    const hanging = jest.fn(
      (_url: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }),
    );
    const client = makeClient(hanging, { timeoutMs: 20, maxRetries: 0 });
    await expect(client.orders.get('a')).rejects.toBeInstanceOf(TimeoutError);
  });

  it('passes a caller abort through without retrying', async () => {
    const controller = new AbortController();
    controller.abort(new Error('stop'));
    const { fetch, calls } = mockFetch(jsonResponse(200, ORDER));
    await expect(makeClient(fetch).orders.get('a', { signal: controller.signal })).rejects.toThrow('stop');
    expect(calls).toHaveLength(0);
  });
});
