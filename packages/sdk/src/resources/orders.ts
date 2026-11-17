import type { HttpClient } from '../http';
import { newIdempotencyKey } from '../idempotency';
import type { CreateOrderParams, ListOrdersParams, Order, OrderList } from '../types';

export interface CallOptions {
  /** Cancel the call. */
  signal?: AbortSignal;
}

export interface CreateOrderOptions extends CallOptions {
  /** Your own key for this create. Default: a new random key per call, reused on that call's retries. */
  idempotencyKey?: string;
}

export class Orders {
  constructor(private readonly http: HttpClient) {}

  /** Creates an order. Redirect the customer to `payment_url`; the result arrives by webhook. */
  create(params: CreateOrderParams, options: CreateOrderOptions = {}): Promise<Order> {
    return this.http.request<Order>({
      method: 'POST',
      path: '/orders',
      body: params,
      idempotencyKey: options.idempotencyKey ?? newIdempotencyKey(),
      retryable: true,
      signal: options.signal,
    });
  }

  /** By our `order_no` or your `client_order_id`. */
  get(ref: string, options: CallOptions = {}): Promise<Order> {
    return this.http.request<Order>({
      method: 'GET',
      path: `/orders/${encodeURIComponent(ref)}`,
      retryable: true,
      signal: options.signal,
    });
  }

  /** One page, newest first. Pass `next_cursor` as `cursor` for the next page. */
  list(params: ListOrdersParams = {}, options: CallOptions = {}): Promise<OrderList> {
    return this.http.request<OrderList>({
      method: 'GET',
      path: '/orders',
      query: { status: params.status, limit: params.limit, cursor: params.cursor },
      retryable: true,
      signal: options.signal,
    });
  }

  /** Only a pending order without a submitted UTR. Not retried automatically: check the order before trying again. */
  cancel(ref: string, options: CallOptions = {}): Promise<Order> {
    return this.http.request<Order>({
      method: 'POST',
      path: `/orders/${encodeURIComponent(ref)}/cancel`,
      retryable: false,
      signal: options.signal,
    });
  }

  /**
   * Every order matching `params`, page by page: `for await (const order of client.orders.listAll()) { ... }`.
   * Stops after the last page.
   */
  async *listAll(params: Omit<ListOrdersParams, 'cursor'> = {}, options: CallOptions = {}): AsyncGenerator<Order> {
    let cursor: string | undefined;
    do {
      const page = await this.list({ ...params, cursor }, options);
      yield* page.data;
      cursor = page.next_cursor ?? undefined;
    } while (cursor);
  }
}
