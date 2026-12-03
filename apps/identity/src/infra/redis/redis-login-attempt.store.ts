import type { Redis } from 'ioredis';
import type { LoginAttemptStore } from '../../application/ports';
import { LoginThrottle } from '../../domain/login-throttle';

export const loginAttemptKey = (key: string) => `identity:login-attempts:${key}`;

// Compare-and-swap on the whole state: an empty expected value means nothing may be stored yet.
const REPLACE_IF_UNCHANGED = `
local stored = redis.call('HGET', KEYS[1], 'failures')
local storedAt = redis.call('HGET', KEYS[1], 'nextAttemptAt')
if ARGV[1] == '' then
  if stored then return 0 end
elseif stored ~= ARGV[1] or storedAt ~= ARGV[2] then
  return 0
end
redis.call('HSET', KEYS[1], 'failures', ARGV[3], 'nextAttemptAt', ARGV[4], 'expiresAt', ARGV[5])
redis.call('PEXPIREAT', KEYS[1], ARGV[5])
return 1
`;

export class RedisLoginAttemptStore implements LoginAttemptStore {
  constructor(private readonly redis: Redis) {}

  async find(key: string): Promise<LoginThrottle | null> {
    const { failures, nextAttemptAt, expiresAt } = await this.redis.hgetall(loginAttemptKey(key));
    if (failures === undefined || nextAttemptAt === undefined || expiresAt === undefined) {
      return null;
    }
    return LoginThrottle.restore({
      failures: Number(failures),
      nextAttemptAt: new Date(Number(nextAttemptAt)),
      expiresAt: new Date(Number(expiresAt)),
    });
  }

  async replace(
    key: string,
    expected: LoginThrottle | null,
    next: LoginThrottle,
  ): Promise<boolean> {
    const replaced = await this.redis.eval(
      REPLACE_IF_UNCHANGED,
      1,
      loginAttemptKey(key),
      expected === null ? '' : String(expected.failures),
      expected === null ? '' : String(expected.nextAttemptAt.getTime()),
      String(next.failures),
      String(next.nextAttemptAt.getTime()),
      String(next.expiresAt.getTime()),
    );
    return replaced === 1;
  }

  async clear(key: string): Promise<void> {
    await this.redis.del(loginAttemptKey(key));
  }
}
