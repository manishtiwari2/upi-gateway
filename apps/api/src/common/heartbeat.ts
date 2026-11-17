/** Redis key the worker refreshes while it runs; the API's readiness check reports its age. */
export const WORKER_HEARTBEAT_KEY = 'smartupi:worker:heartbeat';
/** How often a worker beats, and how long a beat lives without a refresh. */
export const WORKER_HEARTBEAT_EVERY_MS = 15_000;
export const WORKER_HEARTBEAT_TTL_MS = 60_000;

/** Jobs whose last successful run is recorded (Redis) and shown in the readiness check. */
export const JOB_NAMES = [
  'order-expiry',
  'provider-status-poll',
  'refund-reconcile',
  'session-cleanup',
  'email-token-cleanup',
  'webhook-retention',
] as const;
export type JobName = (typeof JOB_NAMES)[number];

export function jobSuccessKey(name: JobName): string {
  return `smartupi:job:${name}:last-success`;
}

/** File the worker touches on every beat; the container health check reads its age. */
export const WORKER_HEARTBEAT_FILE = '/tmp/smartupi-worker-heartbeat';
