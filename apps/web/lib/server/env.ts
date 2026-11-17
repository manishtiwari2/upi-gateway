/**
 * Startup check for the web server's settings (called from instrumentation.ts). A wrong URL should stop the
 * server at boot, not show visitors a broken dashboard. Messages name the variables, never their values.
 */
const URL_VARS = ['NEXT_PUBLIC_API_URL', 'API_INTERNAL_URL', 'PUBLIC_WEB_URL'] as const;
const PRODUCTION_REQUIRED = ['NEXT_PUBLIC_API_URL'] as const;

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

export function checkWebEnv(env: Record<string, string | undefined> = process.env): void {
  const problems: string[] = [];
  for (const name of URL_VARS) {
    const value = env[name];
    if (value && !isHttpUrl(value)) problems.push(`${name}: must be an http(s) URL`);
  }
  if (env.NODE_ENV === 'production') {
    for (const name of PRODUCTION_REQUIRED) {
      if (!env[name]) problems.push(`${name}: is required in production`);
    }
    // Session cookies are only Secure (and __Host-) over https. A warning, not an error: local production
    // builds (e2e on localhost) run on plain http on purpose.
    if (!env.PUBLIC_WEB_URL?.startsWith('https://')) {
      console.warn('PUBLIC_WEB_URL is not an https URL: session cookies will not be marked Secure.');
    }
  }
  if (problems.length > 0) {
    throw new Error(`Invalid environment configuration:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  }
}
