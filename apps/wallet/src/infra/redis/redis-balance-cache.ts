import type { Logger } from '@mall/logger';
import type { Redis } from 'ioredis';
import type { BalanceCache, WalletBalance } from '../../application/ports';

const KEY_PREFIX = 'wallet:balance:';

/**
 * Replaces the stored balance only with a newer version (ADR 0018). Without it, a reader that
 * missed and read the old balance could write it back after a writer's newer one.
 */
const PUT_IF_NEWER = `
local current = redis.call('HGET', KEYS[1], 'version')
if current and tonumber(current) >= tonumber(ARGV[2]) then
  return 0
end
redis.call('HSET', KEYS[1], 'balance', ARGV[1], 'version', ARGV[2])
redis.call('PEXPIRE', KEYS[1], ARGV[3])
return 1
`;

/** NFR-WA04. Failures are logged and swallowed: the cache only ever saves a database read. */
export class RedisBalanceCache implements BalanceCache {
  constructor(
    private readonly redis: Redis,
    private readonly ttlMs: number,
    private readonly logger: Logger,
  ) {}

  async get(customerId: string): Promise<WalletBalance | null> {
    try {
      const [balance, version] = await this.redis.hmget(keyOf(customerId), 'balance', 'version');
      if (balance === null || version === null || balance === undefined || version === undefined) {
        return null;
      }
      return { customerId, balance: Number(balance), version: Number(version) };
    } catch (error) {
      this.logger.warn({ err: error }, 'balance cache read failed, reading the database');
      return null;
    }
  }

  async put(balance: WalletBalance): Promise<void> {
    try {
      await this.redis.eval(
        PUT_IF_NEWER,
        1,
        keyOf(balance.customerId),
        String(balance.balance),
        String(balance.version),
        String(this.ttlMs),
      );
    } catch (error) {
      this.logger.warn({ err: error }, 'balance cache write failed');
    }
  }
}

function keyOf(customerId: string): string {
  return `${KEY_PREFIX}${customerId}`;
}
