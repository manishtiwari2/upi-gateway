import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { isIP } from 'node:net';
import { blockedAddressReason } from './ip-policy';

export interface WebhookUrlOptions {
  /** NODE_ENV is production. Then only https on port 443 is allowed and the insecure flag is ignored. */
  production: boolean;
  /** WEBHOOK_ALLOW_INSECURE=true outside production: allows http, any port and loopback (local testing only). */
  allowInsecure: boolean;
}

export type WebhookUrlCheck = { ok: true; url: URL; hostname: string } | { ok: false; reason: string };

const MAX_URL_LENGTH = 2048;
const INTERNAL_SUFFIXES = ['.local', '.internal', '.localdomain', '.home.arpa'];

/**
 * The part of the SSRF guard that needs no network: the URL's shape and any IP address written in it. The send-time
 * guard (webhook-sender) additionally resolves the name and checks every address it resolves to.
 */
export function checkWebhookUrl(raw: string, options: WebhookUrlOptions): WebhookUrlCheck {
  const insecure = options.allowInsecure && !options.production; // the flag can never relax production
  if (raw.length > MAX_URL_LENGTH) return { ok: false, reason: 'The webhook URL is too long.' };

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: 'The webhook URL is not a valid URL.' };
  }

  const httpAllowed = url.protocol === 'http:' && insecure;
  if (url.protocol !== 'https:' && !httpAllowed) return { ok: false, reason: 'Webhook URLs must use https.' };
  if (url.username || url.password) return { ok: false, reason: 'Webhook URLs cannot contain a username or password.' };
  if (!insecure && url.port !== '' && url.port !== '443') {
    return { ok: false, reason: 'Webhook URLs must use the standard https port (443).' };
  }

  // WHATWG parsing already turns 2130706433, 0x7f.1 and similar into dotted IPv4, and lower-cases names.
  const hostname = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!hostname) return { ok: false, reason: 'The webhook URL has no host.' };

  if (isIP(hostname)) {
    if (blockedAddressReason(hostname, { allowLoopback: insecure })) {
      return { ok: false, reason: 'Webhook URLs cannot point to a private, loopback or reserved address.' };
    }
    return { ok: true, url, hostname };
  }

  const isLocalhost = hostname === 'localhost' || hostname.endsWith('.localhost');
  if (isLocalhost) {
    return insecure ? { ok: true, url, hostname } : { ok: false, reason: 'Webhook URLs cannot point to localhost.' };
  }
  if (!hostname.includes('.') || INTERNAL_SUFFIXES.some((suffix) => hostname.endsWith(suffix))) {
    return { ok: false, reason: 'Webhook URLs must use a public host name.' };
  }
  return { ok: true, url, hostname };
}

/** Reads the environment once and validates URLs when a merchant saves an endpoint (fast, friendly error). */
@Injectable()
export class WebhookUrlPolicy {
  readonly options: WebhookUrlOptions;

  constructor(config: ConfigService) {
    const production = config.get('NODE_ENV') === 'production';
    this.options = { production, allowInsecure: !production && config.get('WEBHOOK_ALLOW_INSECURE') === 'true' };
  }

  /** Throws a 400 with a plain reason, or returns the parsed URL. */
  assertValid(raw: string): URL {
    const result = checkWebhookUrl(raw, this.options);
    if (!result.ok) throw new BadRequestException(result.reason);
    return result.url;
  }
}
