import type { Prisma } from '@prisma/client';

const SENSITIVE_KEY =
  /secret|token|password|passwd|authorization|signature|checksum|credential|api[-_]?key|merchant[-_]?key|salt/i;
const MAX_DEPTH = 6;
const MAX_STRING = 2_000;

/**
 * Makes a provider payload safe to store as `Order.providerResponse`:
 * removes keys that look like credentials, tokens or signatures, and
 * caps depth and string length. Never returns functions or class instances.
 */
export function sanitizeProviderPayload(value: unknown, depth = 0): Prisma.InputJsonValue {
  if (value === null || value === undefined) return {};
  const clean = sanitizeValue(value, depth);
  return clean ?? {};
}

function sanitizeValue(value: unknown, depth: number): unknown {
  if (value === null || typeof value === 'boolean' || typeof value === 'number') return value;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'string') return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}…` : value;
  if (depth >= MAX_DEPTH) return '[truncated]';
  if (Array.isArray(value)) return value.slice(0, 50).map((item) => sanitizeValue(item, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY.test(key)) continue;
      out[key] = sanitizeValue(inner, depth + 1);
    }
    return out;
  }
  return undefined;
}
