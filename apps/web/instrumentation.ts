import { captureRequestError } from '@sentry/nextjs';

/** Runs once when the Next.js server starts. */
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { checkWebEnv } = await import('./lib/server/env');
    checkWebEnv();
    const { initServerSentry } = await import('./lib/server/sentry');
    initServerSentry();
  }
}

/** Errors thrown while rendering a page or running a server action. A no-op when Sentry is not started. */
export const onRequestError = captureRequestError;
