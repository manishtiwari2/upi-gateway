import type { ConfigService } from '@nestjs/config';

/** Base URL of this API as the outside world sees it (providers call back here). */
export function publicApiUrl(config: ConfigService): string {
  const fallback = `http://localhost:${config.get('PORT') ?? 4000}`;
  return String(config.get('PUBLIC_API_URL') ?? fallback).replace(/\/$/, '');
}

/** Where a provider should send callbacks for one payment account. The token identifies the account. */
export function callbackUrl(apiUrl: string, provider: string, token: string): string {
  return `${apiUrl}/v1/callbacks/${provider.toLowerCase()}/${token}`;
}
