import type { HttpClient } from '../http';
import type { CreateRefundParams, Refund, RefundList } from '../types';
import type { CallOptions } from './orders';

export class Refunds {
  constructor(private readonly http: HttpClient) {}

  /**
   * Refunds a paid live gateway order. Safe to retry: the same `client_refund_id` returns the same refund, so
   * this is retried automatically like a read.
   */
  create(orderRef: string, params: CreateRefundParams, options: CallOptions = {}): Promise<Refund> {
    return this.http.request<Refund>({
      method: 'POST',
      path: `/orders/${encodeURIComponent(orderRef)}/refunds`,
      body: params,
      retryable: true,
      signal: options.signal,
    });
  }

  /** By `refund_id`. */
  get(refundId: string, options: CallOptions = {}): Promise<Refund> {
    return this.http.request<Refund>({
      method: 'GET',
      path: `/refunds/${encodeURIComponent(refundId)}`,
      retryable: true,
      signal: options.signal,
    });
  }

  /** All refunds of one order. */
  list(orderRef: string, options: CallOptions = {}): Promise<RefundList> {
    return this.http.request<RefundList>({
      method: 'GET',
      path: `/orders/${encodeURIComponent(orderRef)}/refunds`,
      retryable: true,
      signal: options.signal,
    });
  }
}
