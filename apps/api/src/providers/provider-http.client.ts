import { Injectable } from '@nestjs/common';
import { ProviderError } from './provider-error';

export interface ProviderHttpRequest {
  method: 'GET' | 'POST';
  url: string;
  headers?: Record<string, string>;
  /** Already serialised (JSON text or form-encoded). */
  body?: string;
  timeoutMs?: number;
}

export interface ProviderHttpResponse {
  status: number;
  /** Parsed JSON, or null when the body is empty or not JSON. */
  body: unknown;
}

export const PROVIDER_TIMEOUT_MS = 10_000;

function parseJson(text: string): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/**
 * The one place that makes HTTP calls to payment providers. It never logs
 * requests or responses, and errors carry no provider text. Tests replace
 * `send` so nothing reaches a real endpoint.
 */
@Injectable()
export class ProviderHttpClient {
  async send(request: ProviderHttpRequest): Promise<ProviderHttpResponse> {
    let response: Response;
    try {
      response = await fetch(request.url, {
        method: request.method,
        headers: request.headers,
        body: request.body,
        redirect: 'error', // a provider API never needs to redirect us
        signal: AbortSignal.timeout(request.timeoutMs ?? PROVIDER_TIMEOUT_MS),
      });
    } catch (error) {
      const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
      throw new ProviderError(timedOut ? 'timeout' : 'network');
    }

    const text = await response.text().catch(() => '');
    return { status: response.status, body: parseJson(text) };
  }
}
