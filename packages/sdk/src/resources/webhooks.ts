// Bundled from packages/shared at build time (relative import), so the SDK and the server sign and verify with
// the very same code and the package keeps zero runtime dependencies.
import {
  verifyWebhookSignature,
  WEBHOOK_DEFAULT_TOLERANCE_SEC,
  type WebhookHeaders,
} from '../../../shared/src/webhook-signature';
import { SmartUpiError } from '../errors';
import type { WebhookEvent } from '../types';

export type { WebhookHeaders };

export interface VerifyOptions {
  /** Maximum age of the signature timestamp in seconds. Default 300. */
  toleranceSec?: number;
}

export class Webhooks {
  /**
   * True only if `webhook-signature` matches the raw body under one of `secrets` (pass two during a secret
   * rotation) and its timestamp is fresh. Pass the body exactly as received, before JSON parsing.
   */
  verify(
    rawBody: string | Uint8Array,
    headers: WebhookHeaders,
    secrets: string | string[],
    options: VerifyOptions = {},
  ): boolean {
    return verifyWebhookSignature(
      rawBody,
      headers,
      Array.isArray(secrets) ? secrets : [secrets],
      options.toleranceSec ?? WEBHOOK_DEFAULT_TOLERANCE_SEC,
    );
  }

  /**
   * Verifies the signature, then parses the body. Throws a SmartUpiError (code `invalid_signature`) when the
   * signature does not match, so an unverified body is never returned.
   */
  constructEvent(
    rawBody: string | Uint8Array,
    headers: WebhookHeaders,
    secrets: string | string[],
    options: VerifyOptions = {},
  ): WebhookEvent {
    if (!this.verify(rawBody, headers, secrets, options)) {
      throw new SmartUpiError('Webhook signature verification failed.', { code: 'invalid_signature' });
    }
    const text = typeof rawBody === 'string' ? rawBody : new TextDecoder().decode(rawBody);
    return JSON.parse(text) as WebhookEvent;
  }
}
