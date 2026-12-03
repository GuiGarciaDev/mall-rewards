import type { StartedRedisContainer } from '@testcontainers/redis';
import type { Redis } from 'ioredis';
import { loginAttemptStoreContract } from '../../../test/contracts/login-attempt-store.contract';
import { startRedisClient } from '../../../test/support';
import { LoginThrottle } from '../../domain/login-throttle';
import { loginAttemptKey, RedisLoginAttemptStore } from './redis-login-attempt.store';

describe('RedisLoginAttemptStore', () => {
  let container: StartedRedisContainer;
  let redis: Redis;

  beforeAll(async () => {
    ({ container, redis } = await startRedisClient());
  });

  afterAll(async () => {
    redis.disconnect();
    await container.stop();
  });

  describe('contract', () => {
    loginAttemptStoreContract(async () => {
      await redis.flushdb();
      return new RedisLoginAttemptStore(redis);
    });
  });

  describe('Redis specifics', () => {
    let store: RedisLoginAttemptStore;

    beforeEach(async () => {
      await redis.flushdb();
      store = new RedisLoginAttemptStore(redis);
    });

    it('FR-ID11: Redis forgets the failures when the state expires', async () => {
      const now = Date.now();
      const state = LoginThrottle.restore({
        failures: 4,
        nextAttemptAt: new Date(now + 2_000),
        expiresAt: new Date(now + 60_000),
      });

      await store.replace('key-ttl', null, state);

      const ttl = await redis.pttl(loginAttemptKey('key-ttl'));
      expect(ttl).toBeGreaterThan(55_000);
      expect(ttl).toBeLessThanOrEqual(60_000);
    });

    it('FR-ID11: of 20 simultaneous first claims of one key, exactly one is stored', async () => {
      const now = Date.now();
      const claims = Array.from({ length: 20 }, (_, index) =>
        LoginThrottle.restore({
          failures: 1,
          nextAttemptAt: new Date(now + index),
          expiresAt: new Date(now + 60_000),
        }),
      );

      const results = await Promise.all(claims.map((claim) => store.replace('race', null, claim)));

      expect(results.filter(Boolean)).toHaveLength(1);
      await expect(store.find('race')).resolves.toMatchObject({
        nextAttemptAt: claims[results.indexOf(true)]?.nextAttemptAt,
      });
    });
  });
});
