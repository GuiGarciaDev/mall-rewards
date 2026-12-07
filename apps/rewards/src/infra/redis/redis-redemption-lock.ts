import type { IdGenerator } from '@mall/kernel';
import type { Logger } from '@mall/logger';
import type { Redis } from 'ioredis';
import { setTimeout as sleep } from 'node:timers/promises';
import { RedemptionInProgressError } from '../../application/errors';
import type { RedemptionLock } from '../../application/ports';

export interface LockSettings {
  /** Longer than a request takes, so the lock outlives its work; it frees itself after a crash. */
  ttlMs: number;
  /** How long a request waits for the one holding the lock, such as a retry of the same click. */
  waitMs: number;
  retryMs: number;
}

// Deletes the key only while it still holds this request's token: a lock that expired and was taken
// by another request is not released by the first one.
const RELEASE = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0`;

/**
 * NFR-RW04. The lock keeps a customer's simultaneous requests for one reward in line, so a retry
 * finds the redemption of the first instead of racing it. It is not what keeps the data right: the
 * unique index on the Idempotency-Key and the conditional stock decrement are. With Redis away the
 * request goes on without it, and those decide.
 */
export class RedisRedemptionLock implements RedemptionLock {
  constructor(
    private readonly redis: Redis,
    private readonly ids: IdGenerator,
    private readonly logger: Logger,
    private readonly settings: LockSettings,
  ) {}

  async run<T>(customerId: string, rewardId: string, work: () => Promise<T>): Promise<T> {
    const key = `rewards:redemption-lock:${customerId}:${rewardId}`;
    const token = this.ids.generate();
    let acquired: boolean;
    try {
      acquired = await this.acquire(key, token);
    } catch (error) {
      this.logger.warn({ err: error }, 'redemption lock unavailable, relying on the database');
      return work();
    }
    if (!acquired) {
      throw new RedemptionInProgressError();
    }
    try {
      return await work();
    } finally {
      await this.redis.eval(RELEASE, 1, key, token).catch((error: unknown) => {
        this.logger.warn({ err: error }, 'could not release the redemption lock; it will expire');
      });
    }
  }

  private async acquire(key: string, token: string): Promise<boolean> {
    const deadline = Date.now() + this.settings.waitMs;
    for (;;) {
      if ((await this.redis.set(key, token, 'PX', this.settings.ttlMs, 'NX')) === 'OK') {
        return true;
      }
      if (Date.now() >= deadline) {
        return false;
      }
      await sleep(this.settings.retryMs);
    }
  }
}
