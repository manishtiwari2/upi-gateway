// Bundled from packages/shared at build time (relative import), so the SDK and the server sign and verify with
// the very same code and the package keeps zero runtime dependencies.
import {
  verifyWebhookSignature,
  WEBHOOK_DEFAULT_TOLERANCE_SEC,
  type WebhookHeaders,
} from '../../../shared/src/webhook-signature';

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
}
