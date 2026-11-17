import type { Environment } from './types';

/**
 * The environment follows from the key: `test_...` is sandbox, `live_...` is live. The secret must match it
 * (`sk_test_...` / `sk_live_...`), so a sandbox key never goes out with a live secret by mistake.
 */
export function environmentFromKeys(apiKey: string, apiSecret: string): Environment {
  const environment = apiKey.startsWith('live_') ? 'live' : apiKey.startsWith('test_') ? 'sandbox' : null;
  if (!environment) {
    throw new TypeError('apiKey must start with "test_" (sandbox) or "live_" (live).');
  }
  const secretPrefix = environment === 'live' ? 'sk_live_' : 'sk_test_';
  if (!apiSecret.startsWith(secretPrefix)) {
    throw new TypeError(`apiSecret must start with "${secretPrefix}" to match a ${environment} apiKey.`);
  }
  return environment;
}
