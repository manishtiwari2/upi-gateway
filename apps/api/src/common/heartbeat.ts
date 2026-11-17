/** Redis key the worker refreshes while it runs; the API's readiness check reports its age. */
export const WORKER_HEARTBEAT_KEY = 'smartupi:worker:heartbeat';
/** How often a worker beats, and how long a beat lives without a refresh. */
export const WORKER_HEARTBEAT_EVERY_MS = 15_000;
export const WORKER_HEARTBEAT_TTL_MS = 60_000;
