import { BASE_URL, header, jsonResponse, makeClient, mockFetch } from './helpers';

const order = (no: string) => ({ order_no: no, status: 'pending' });

describe('orders', () => {
  it('create sends the body and a generated Idempotency-Key, reused on retry', async () => {
    const { fetch, calls } = mockFetch(jsonResponse(500, { message: 'oops' }), jsonResponse(201, order('TST1')));
    await makeClient(fetch).orders.create({ amount: '499.00', client_order_id: '1042' });

    expect(calls).toHaveLength(2);
    expect(calls[0]!.init.method).toBe('POST');
    expect(calls[0]!.url).toBe(`${BASE_URL}/v1/orders`);
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({ amount: '499.00', client_order_id: '1042' });
    const key = header(calls[0]!, 'Idempotency-Key');
    expect(key).toMatch(/^sdk-/);
    expect(header(calls[1]!, 'Idempotency-Key')).toBe(key);
  });

  it('create uses the caller key and a new key per call', async () => {
    const { fetch, calls } = mockFetch(
      jsonResponse(201, order('A')),
      jsonResponse(201, order('B')),
      jsonResponse(201, order('C')),
    );
    const client = makeClient(fetch);
    await client.orders.create({ amount: '1.00', client_order_id: 'a' }, { idempotencyKey: 'mine-1' });
    await client.orders.create({ amount: '1.00', client_order_id: 'b' });
    await client.orders.create({ amount: '1.00', client_order_id: 'c' });

    expect(header(calls[0]!, 'Idempotency-Key')).toBe('mine-1');
    expect(header(calls[1]!, 'Idempotency-Key')).not.toBe(header(calls[2]!, 'Idempotency-Key'));
  });

  it('list sends the query and skips undefined values', async () => {
    const { fetch, calls } = mockFetch(jsonResponse(200, { data: [], next_cursor: null }));
    await makeClient(fetch).orders.list({ status: 'paid', limit: 5 });
    expect(calls[0]!.url).toBe(`${BASE_URL}/v1/orders?status=paid&limit=5`);
  });

  it('listAll walks every page', async () => {
    const { fetch, calls } = mockFetch(
      jsonResponse(200, { data: [order('A'), order('B')], next_cursor: 'c1' }),
      jsonResponse(200, { data: [order('C')], next_cursor: null }),
    );
    const seen: string[] = [];
    for await (const item of makeClient(fetch).orders.listAll({ limit: 2 })) seen.push(item.order_no);

    expect(seen).toEqual(['A', 'B', 'C']);
    expect(calls[1]!.url).toContain('cursor=c1');
  });

  it('encodes refs in the path', async () => {
    const { fetch, calls } = mockFetch(jsonResponse(200, order('X')), jsonResponse(200, order('X')));
    const client = makeClient(fetch);
    await client.orders.get('my order/1');
    await client.orders.cancel('a b');
    expect(calls[0]!.url).toBe(`${BASE_URL}/v1/orders/my%20order%2F1`);
    expect(calls[1]!.url).toBe(`${BASE_URL}/v1/orders/a%20b/cancel`);
  });
});

describe('refunds', () => {
  const refund = { refund_id: 'r1', status: 'pending' };

  it('create posts to the order and retries without an Idempotency-Key header', async () => {
    const { fetch, calls } = mockFetch(jsonResponse(503, { message: 'down' }), jsonResponse(201, refund));
    await makeClient(fetch).refunds.create('ORD1', { amount: '10.00', client_refund_id: 'rf-1' });

    expect(calls).toHaveLength(2);
    expect(calls[0]!.url).toBe(`${BASE_URL}/v1/orders/ORD1/refunds`);
    expect(header(calls[0]!, 'Idempotency-Key')).toBeUndefined();
    expect(JSON.parse(calls[1]!.init.body as string)).toEqual({ amount: '10.00', client_refund_id: 'rf-1' });
  });

  it('get and list hit the right paths', async () => {
    const { fetch, calls } = mockFetch(jsonResponse(200, refund), jsonResponse(200, { data: [refund] }));
    const client = makeClient(fetch);
    await client.refunds.get('r1');
    await expect(client.refunds.list('ORD1')).resolves.toEqual({ data: [refund] });
    expect(calls.map((call) => call.url)).toEqual([`${BASE_URL}/v1/refunds/r1`, `${BASE_URL}/v1/orders/ORD1/refunds`]);
  });
});
