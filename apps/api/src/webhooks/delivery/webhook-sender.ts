import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { Agent, request } from 'undici';
import { blockedAddressReason } from '../ip-policy';
import { checkWebhookUrl, type WebhookUrlOptions } from '../webhook-url';
import { DeliveryConfig } from './delivery-config';

export interface SendInput {
  url: string;
  body: string;
  headers: Record<string, string>;
}

/** What happened to one request. `errorLabel` is a short stable word (never a raw error message). */
export interface SendResult {
  success: boolean;
  statusCode: number | null;
  responseBody: string | null;
  errorLabel: string | null;
  durationMs: number;
}

/** DNS in one place, so tests can stub it. */
@Injectable()
export class WebhookResolver {
  async resolve(hostname: string): Promise<{ address: string; family: number }[]> {
    return lookup(hostname, { all: true });
  }
}

/**
 * Sends one webhook request, and is the SSRF guard at send time. Order of work:
 *  1. Check the URL again (not just when it was saved): https, port 443, no credentials, no internal names.
 *  2. Resolve the name ourselves and refuse if ANY address is private, loopback, link-local, CGNAT, multicast,
 *     unspecified or reserved (IPv6 and IPv4-mapped forms included).
 *  3. Connect to the vetted address only (custom `lookup` on the undici Agent), so a DNS answer that changes
 *     between the check and the connection (DNS rebinding) cannot send us somewhere else. TLS still verifies the
 *     certificate against the real host name.
 *  4. Never follow a redirect (undici does not unless asked to), read at most 2 KB of the answer, 10 s in total.
 * 2xx is success. Everything else (non-2xx, timeout, DNS, TLS, connection error, refusal) is a failed attempt.
 */
@Injectable()
export class WebhookSender {
  private readonly urlOptions: WebhookUrlOptions;

  constructor(
    config: ConfigService,
    private readonly delivery: DeliveryConfig,
    private readonly resolver: WebhookResolver,
  ) {
    const production = config.get('NODE_ENV') === 'production';
    // The insecure flag is for local testing only: it is ignored when NODE_ENV is production.
    this.urlOptions = { production, allowInsecure: !production && config.get('WEBHOOK_ALLOW_INSECURE') === 'true' };
  }

  async send(input: SendInput): Promise<SendResult> {
    const started = Date.now();
    const done = (partial: Partial<SendResult> & { success: boolean }): SendResult => ({
      statusCode: null,
      responseBody: null,
      errorLabel: null,
      durationMs: Date.now() - started,
      ...partial,
    });

    const checked = checkWebhookUrl(input.url, this.urlOptions);
    if (!checked.ok) return done({ success: false, errorLabel: 'blocked_url' });

    let address: { address: string; family: number };
    try {
      const resolved = await this.resolveAndVet(checked.hostname);
      if (!resolved) return done({ success: false, errorLabel: 'blocked_address' });
      address = resolved;
    } catch (error) {
      return done({ success: false, errorLabel: labelFor(error, 'dns_error') });
    }

    const agent = new Agent({
      connect: {
        timeout: this.delivery.timeoutMs,
        // The only place a name becomes an address: always the one we vetted above.
        lookup: (_hostname: string, options: { all?: boolean }, callback: LookupCallback) => {
          if (options?.all) callback(null, [{ address: address.address, family: address.family }]);
          else callback(null, address.address, address.family);
        },
      },
      headersTimeout: this.delivery.timeoutMs,
      bodyTimeout: this.delivery.timeoutMs,
      keepAliveTimeout: 1,
    });

    try {
      const response = await request(checked.url, {
        method: 'POST',
        headers: input.headers,
        body: input.body,
        dispatcher: agent,
        signal: AbortSignal.timeout(this.delivery.timeoutMs),
      });
      const responseBody = await readLimited(response.body, this.delivery.responseBodyLimit);
      const success = response.statusCode >= 200 && response.statusCode < 300;
      return done({
        success,
        statusCode: response.statusCode,
        responseBody,
        errorLabel: success ? null : `http_${response.statusCode}`,
      });
    } catch (error) {
      return done({ success: false, errorLabel: labelFor(error, 'connection_failed') });
    } finally {
      void agent.destroy();
    }
  }

  /** The first address of the host that may be used, or null if ANY of its addresses is refused. */
  private async resolveAndVet(hostname: string): Promise<{ address: string; family: number } | null> {
    const policy = { allowLoopback: this.urlOptions.allowInsecure };
    const family = isIP(hostname);
    const addresses = family ? [{ address: hostname, family }] : await this.resolver.resolve(hostname);
    if (addresses.length === 0) throw Object.assign(new Error('no address'), { code: 'ENOTFOUND' });
    if (addresses.some((entry) => blockedAddressReason(entry.address, policy) !== null)) return null;
    return addresses[0];
  }
}

type LookupCallback = {
  (error: Error | null, address: string, family: number): void;
  (error: Error | null, addresses: { address: string; family: number }[]): void;
};

/** Reads at most `limit` bytes of the answer (as text), then stops downloading. */
async function readLimited(body: AsyncIterable<Buffer>, limit: number): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of body) {
      chunks.push(chunk);
      size += chunk.length;
      if (size >= limit) break;
    }
  } catch {
    // The status code is what matters; a broken body is not a reason to lose it.
  }
  return Buffer.concat(chunks).subarray(0, limit).toString('utf8');
}

const TIMEOUT_CODES = new Set([
  'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'ABORT_ERR',
]);

/** Maps an error to a short label. Raw messages are never stored: they can carry addresses or paths. */
export function labelFor(error: unknown, fallback: string): string {
  const err = error as { code?: string; name?: string; cause?: { code?: string } } | null;
  const code = err?.code ?? err?.cause?.code ?? '';
  if (err?.name === 'TimeoutError' || err?.name === 'AbortError' || TIMEOUT_CODES.has(code)) return 'timeout';
  if (code === 'ECONNREFUSED') return 'connection_refused';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'dns_error';
  if (code === 'ECONNRESET' || code === 'UND_ERR_SOCKET' || code === 'EPIPE') return 'connection_reset';
  if (/^(CERT_|ERR_TLS|ERR_SSL|DEPTH_ZERO|UNABLE_TO_|SELF_SIGNED|HOSTNAME_MISMATCH)/.test(code)) return 'tls_error';
  return fallback;
}
