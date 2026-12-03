import type { Redis } from 'ioredis';
import type { RateLimitCounter } from '../../application/ports';
import type { WindowUsage } from '../../domain/rate-limit';

// INCR and PEXPIRE run atomically, so the instances sharing Redis add up to the same count and a
// window never loses its expiry. The window starts on its first hit (fixed window).
const INCREMENT_SCRIPT = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return { count, ttl }
`;

const KEY_PREFIX = 'gateway:rate-limit:';

/**
 * Without the offline queue and with a command timeout, an unavailable Redis fails the call at once
 * instead of holding the request.
 */
export const RATE_LIMIT_REDIS_OPTIONS = {
  enableOfflineQueue: false,
  maxRetriesPerRequest: 1,
  commandTimeout: 500,
} as const;

export class RedisRateLimitCounter implements RateLimitCounter {
  constructor(private readonly redis: Redis) {}

  async increment(key: string, windowMs: number): Promise<WindowUsage> {
    const [count, resetInMs] = (await this.redis.eval(
      INCREMENT_SCRIPT,
      1,
      rateLimitKey(key),
      windowMs,
    )) as [number, number];
    return { count, resetInMs };
  }
}

export function rateLimitKey(key: string): string {
  return `${KEY_PREFIX}${key}`;
}
