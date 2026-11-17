import { z } from 'zod';

/**
 * Environment checks at startup, so a missing or malformed setting stops the process at boot instead of failing
 * on the first payment. Error messages list variable NAMES only, never values (they may be secrets).
 * The API and the worker have separate schemas: each process requires only what it uses.
 */

const optionalString = z.string().trim().min(1).optional();
const url = z.url();
const positiveInt = z.coerce.number().int().positive();
const redisUrl = z.string().regex(/^rediss?:\/\//, 'must be a redis:// URL');

const base = z.object({
  // Any name (staging, qa, ...); only `production` and `test` change behaviour.
  NODE_ENV: z.string().trim().min(1).optional(),
  DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//, 'must be a postgres:// URL'),
  CREDENTIALS_ENCRYPTION_KEY: z
    .string()
    .refine((value) => Buffer.from(value, 'base64').length === 32, 'must be 32 bytes, base64'),
  PUBLIC_WEB_URL: url.optional(),
  PUBLIC_API_URL: url.optional(),
  SMTP_HOST: optionalString,
  SMTP_PORT: positiveInt.optional(),
  SMTP_USER: optionalString,
  SMTP_PASS: optionalString,
  SMTP_SECURE: z.enum(['true', 'false']).optional(),
  EMAIL_FROM: optionalString,
  SENTRY_DSN: url.optional(),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).optional(),
});

/** In production these must be set: there is no safe localhost default for them. */
function requireInProduction(names: string[]) {
  return (env: Record<string, unknown>, ctx: z.RefinementCtx) => {
    if (env.NODE_ENV !== 'production') return;
    for (const name of names) {
      if (env[name] === undefined) ctx.addIssue({ code: 'custom', path: [name], message: 'is required in production' });
    }
  };
}

export const apiEnvSchema = base
  .extend({
    PORT: positiveInt.optional(),
    TRUST_PROXY: z.coerce.number().int().min(0).optional(),
    // The per-key rate limit keeps its counters in Redis.
    REDIS_URL: redisUrl,
    ORDER_EXPIRY_MINUTES: positiveInt.optional(),
  })
  // TRUST_PROXY: without it every visitor shares the proxy's IP, and so the per-IP and login limits.
  .superRefine(requireInProduction(['PUBLIC_WEB_URL', 'PUBLIC_API_URL', 'SMTP_HOST', 'EMAIL_FROM', 'TRUST_PROXY']));

export const workerEnvSchema = base
  .extend({
    REDIS_URL: redisUrl,
    WEBHOOK_WORKER_CONCURRENCY: positiveInt.optional(),
    WEBHOOK_TIMEOUT_MS: positiveInt.optional(),
    WEBHOOK_RELAY_INTERVAL_MS: positiveInt.optional(),
    WEBHOOK_CLAIM_LEASE_MS: positiveInt.optional(),
  })
  // The worker sends no email; it needs the web URL for payment_url in webhook payloads.
  .superRefine(requireInProduction(['PUBLIC_WEB_URL']));

/**
 * For `ConfigModule.forRoot({ validate })`. Returns the raw values unchanged (other code reads them as strings
 * today); it only fails when something is missing or malformed.
 */
export function validateEnv(schema: z.ZodType) {
  return (config: Record<string, unknown>): Record<string, unknown> => {
    // An empty value means "not set".
    const cleaned = Object.fromEntries(Object.entries(config).filter(([, value]) => value !== ''));
    const result = schema.safeParse(cleaned);
    if (!result.success) {
      const problems = result.error.issues.map((issue) => `  - ${issue.path.join('.') || '(env)'}: ${issue.message}`);
      throw new Error(`Invalid environment configuration:\n${problems.join('\n')}`);
    }
    return config;
  };
}
