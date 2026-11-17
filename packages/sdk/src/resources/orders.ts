import type { HttpClient } from '../http';
import { newIdempotencyKey } from '../idempotency';
import type { CreateOrderParams, Order } from '../types';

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
}
