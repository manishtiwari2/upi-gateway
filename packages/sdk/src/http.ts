import { ConnectionError, errorFromResponse, SmartUpiError, TimeoutError } from './errors';
import type { RetryPolicy } from './retry';

export const SDK_VERSION = '0.1.0';

export interface HttpConfig {
  baseUrl: string;
  apiKey: string;
  apiSecret: string;
  timeoutMs: number;
  retry: RetryPolicy;
  fetch: typeof fetch;
}

export interface RequestOptions {
  method: 'GET' | 'POST';
  path: string;
  query?: Record<string, string | number | undefined>;
  body?: unknown;
  idempotencyKey?: string;
  /** Retry on network errors, 429 and 5xx. Only for reads and creates that carry an idempotency key or id. */
  retryable: boolean;
  /** Your own signal to cancel the call. */
  signal?: AbortSignal;
}

function buildUrl(baseUrl: string, path: string, query: RequestOptions['query']): string {
  const url = new URL(`${baseUrl.replace(/\/$/, '')}/v1${path}`);
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined) url.searchParams.set(key, String(value));
  }
  return url.toString();
}

async function readBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

export class HttpClient {
  constructor(private readonly config: HttpConfig) {}

  async request<T>(options: RequestOptions): Promise<T> {
    const response = await this.send(options);
    const body = await readBody(response);
    if (!response.ok) throw errorFromResponse(response.status, body, response.headers);
    return body as T;
  }

  /** One HTTP attempt with its own timeout. Throws TimeoutError / ConnectionError when no answer arrives. */
  private async send(options: RequestOptions): Promise<Response> {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.config.timeoutMs);
    const onAbort = () => controller.abort(options.signal?.reason);
    options.signal?.addEventListener('abort', onAbort, { once: true });

    const headers: Record<string, string> = {
      Accept: 'application/json',
      'User-Agent': `smartupi-node/${SDK_VERSION}`,
      'X-Api-Key': this.config.apiKey,
      'X-Api-Secret': this.config.apiSecret,
    };
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey;

    try {
      if (options.signal?.aborted) throw options.signal.reason;
      return await this.config.fetch(buildUrl(this.config.baseUrl, options.path, options.query), {
        method: options.method,
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: controller.signal,
      });
    } catch (error) {
      if (options.signal?.aborted) throw error; // the caller cancelled: not ours to wrap or retry
      if (timedOut) throw new TimeoutError(`No answer within ${this.config.timeoutMs} ms.`, { cause: error });
      if (error instanceof SmartUpiError) throw error;
      throw new ConnectionError('Could not reach the SmartUPI API.', { cause: error });
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
    }
  }
}
