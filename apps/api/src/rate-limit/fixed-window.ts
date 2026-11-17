import type IORedis from 'ioredis';

/**
 * One atomic step of a fixed-window counter: INCR, set the window's expiry on the first hit, return the count and
 * the time left. Atomic in Redis, so parallel requests (or several API instances) never under-count.
 */
const SCRIPT = `
local count = redis.call('INCR', KEYS[1])
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {count, ttl}
`;

export interface WindowHit {
  count: number;
  resetInMs: number;
}

export async function hitFixedWindow(redis: IORedis, key: string, windowMs: number): Promise<WindowHit> {
  const [count, ttl] = (await redis.eval(SCRIPT, 1, key, String(windowMs))) as [number, number];
  return { count, resetInMs: ttl };
}
