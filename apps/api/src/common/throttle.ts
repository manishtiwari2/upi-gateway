/**
 * Tests switch rate limits off with THROTTLE_DISABLED=true. In production the flag is ignored, so a stray
 * setting can never remove the limits there (same rule as WEBHOOK_ALLOW_INSECURE).
 */
export function throttlingDisabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.THROTTLE_DISABLED === 'true' && env.NODE_ENV !== 'production';
}
