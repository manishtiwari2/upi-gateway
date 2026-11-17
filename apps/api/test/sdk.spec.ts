import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { AuthenticationError, NotFoundError, SmartUpi, UnprocessableError, ValidationError } from '@upi-gateway/node';
import { orderListResponseSchema, orderResponseSchema, refundListResponseSchema } from '@upi/shared';
import type { PrismaService } from '../src/prisma/prisma.service';
import { createApp, createKey, resetDatabase, signup } from './helpers';

/**
 * The Node SDK against the real app on a random port: every result must parse with the server's response
 * schemas, so the SDK's types and the API cannot drift apart unnoticed.
 */
describe('Node SDK against the real API', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let baseUrl: string;

  beforeAll(async () => {
    ({ app, prisma } = await createApp());
    await app.listen(0, '127.0.0.1');
    baseUrl = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
  });
  afterAll(async () => app.close());
  beforeEach(async () => resetDatabase(prisma));

  async function sandboxClient() {
    const owner = await signup(app);
    const key = await createKey(app, owner.token, 'sandbox');
    return { key, client: new SmartUpi({ apiKey: key.key, apiSecret: key.secret, baseUrl }) };
  }

  it('creates, reads, lists and cancels orders', async () => {
    const { client } = await sandboxClient();
    expect(client.environment).toBe('sandbox');

    const created = await client.orders.create({ amount: '499', client_order_id: 'sdk-1' });
    expect(orderResponseSchema.parse(created)).toMatchObject({ amount: '499.00', status: 'pending' });

    const byClientId = await client.orders.get('sdk-1');
    expect(byClientId.order_no).toBe(created.order_no);

    const page = await client.orders.list({ limit: 10 });
    expect(orderListResponseSchema.parse(page).data.map((order) => order.order_no)).toEqual([created.order_no]);

    const cancelled = await client.orders.cancel(created.order_no);
    expect(orderResponseSchema.parse(cancelled).status).toBe('cancelled');
  });

  it('replays a create with the same idempotency key instead of making a second order', async () => {
    const { client } = await sandboxClient();
    const first = await client.orders.create({ amount: '10', client_order_id: 'sdk-2' }, { idempotencyKey: 'k-1' });
    const again = await client.orders.create({ amount: '10', client_order_id: 'sdk-2' }, { idempotencyKey: 'k-1' });

    expect(again.order_no).toBe(first.order_no);
    expect(await prisma.order.count()).toBe(1);
  });

  it('walks every page with listAll', async () => {
    const { client } = await sandboxClient();
    for (const id of ['p1', 'p2', 'p3']) await client.orders.create({ amount: '1', client_order_id: id });

    const seen: string[] = [];
    for await (const order of client.orders.listAll({ limit: 2 })) seen.push(order.client_order_id);
    expect(seen.sort()).toEqual(['p1', 'p2', 'p3']);
  });

  it('maps API errors to the SDK error classes', async () => {
    const { client, key } = await sandboxClient();

    await expect(client.orders.get('missing')).rejects.toBeInstanceOf(NotFoundError);
    const invalid = await client.orders.create({ amount: 'abc', client_order_id: 'x' }).catch((e: unknown) => e);
    expect(invalid).toBeInstanceOf(ValidationError);
    expect((invalid as ValidationError).errors.map((error) => error.field)).toContain('amount');

    const order = await client.orders.create({ amount: '5', client_order_id: 'r-1' });
    await expect(
      client.refunds.create(order.order_no, { amount: '1', client_refund_id: 'rf-1' }),
    ).rejects.toBeInstanceOf(UnprocessableError); // sandbox orders cannot be refunded
    expect(refundListResponseSchema.parse(await client.refunds.list(order.order_no)).data).toEqual([]);

    const wrong = new SmartUpi({ apiKey: key.key, apiSecret: 'sk_test_wrong', baseUrl, maxRetries: 0 });
    await expect(wrong.orders.list()).rejects.toBeInstanceOf(AuthenticationError);
  });
});
