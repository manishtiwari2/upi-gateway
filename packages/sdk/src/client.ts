import { environmentFromKeys } from './environment';
import { HttpClient } from './http';
import { Orders } from './resources/orders';
import { Refunds } from './resources/refunds';
import { Webhooks } from './resources/webhooks';
import { DEFAULT_RETRY, type RetryPolicy } from './retry';
import type { Environment } from './types';

export interface SmartUpiOptions {
  /** `test_...` (sandbox) or `live_...` (live). */
  apiKey: string;
  /** `sk_test_...` or `sk_live_...`, matching the key. Keep it on your server. */
  apiSecret: string;
  /** The API address from your dashboard, without `/v1`. */
  baseUrl: string;
  /** Per attempt. Default 30 000 ms. */
  timeoutMs?: number;
  /** Retries for reads and idempotent creates. Default 2. Set 0 to turn retries off. */
  maxRetries?: number;
  /** Override the backoff (mainly for tests). */
  retry?: Partial<Omit<RetryPolicy, 'maxRetries'>>;
  /** Your own fetch (a proxy agent, or a mock in tests). Default: the global fetch. */
  fetch?: typeof fetch;
}

/**
 * SmartUPI API client. Create one per process and reuse it.
 *
 * ```ts
 * const smartupi = new SmartUpi({ apiKey, apiSecret, baseUrl: 'https://api.example.com' });
 * const order = await smartupi.orders.create({ amount: '499.00', client_order_id: '1042' });
 * ```
 */
export class SmartUpi {
  /** From the key prefix: `sandbox` for `test_` keys, `live` for `live_` keys. */
  readonly environment: Environment;
  readonly orders: Orders;
  readonly refunds: Refunds;
  readonly webhooks: Webhooks;

  constructor(options: SmartUpiOptions) {
    if (!options.baseUrl) throw new TypeError('baseUrl is required.');
    this.environment = environmentFromKeys(options.apiKey, options.apiSecret);
    const fetchImpl = options.fetch ?? globalThis.fetch;
    if (typeof fetchImpl !== 'function') throw new TypeError('No fetch available: use Node 18+ or pass `fetch`.');

    const http = new HttpClient({
      baseUrl: options.baseUrl,
      apiKey: options.apiKey,
      apiSecret: options.apiSecret,
      timeoutMs: options.timeoutMs ?? 30_000,
      retry: { ...DEFAULT_RETRY, ...options.retry, maxRetries: options.maxRetries ?? DEFAULT_RETRY.maxRetries },
      fetch: fetchImpl,
    });
    this.orders = new Orders(http);
    this.refunds = new Refunds(http);
    this.webhooks = new Webhooks();
  }
}
