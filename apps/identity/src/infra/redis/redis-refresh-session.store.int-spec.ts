import type { StartedRedisContainer } from '@testcontainers/redis';
import type { Redis } from 'ioredis';
import {
  refreshSessionStoreContract,
  session,
} from '../../../test/contracts/refresh-session-store.contract';
import { startRedisClient } from '../../../test/support';
import { RefreshSession } from '../../domain/refresh-session';
import {
  RedisRefreshSessionStore,
  sessionKey,
  userSessionsKey,
} from './redis-refresh-session.store';

describe('RedisRefreshSessionStore', () => {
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
    refreshSessionStoreContract(async () => {
      await redis.flushdb();
      return new RedisRefreshSessionStore(redis);
    });
  });

  describe('Redis specifics', () => {
    let store: RedisRefreshSessionStore;

    beforeEach(async () => {
      await redis.flushdb();
      store = new RedisRefreshSessionStore(redis);
    });

    it('NFR-ID02: expires the session in Redis at the refresh token expiry', async () => {
      const now = Date.now();
      const created = RefreshSession.start({
        familyId: 'family-ttl',
        userId: 'user-1',
        tokenHash: 'hash',
        now: new Date(now),
        ttlMs: 60_000,
      });

      await store.create(created);

      const sessionTtl = await redis.pttl(sessionKey('family-ttl'));
      const indexTtl = await redis.pttl(userSessionsKey('user-1'));
      expect(sessionTtl).toBeGreaterThan(55_000);
      expect(sessionTtl).toBeLessThanOrEqual(60_000);
      expect(indexTtl).toBeGreaterThan(55_000);
      expect(indexTtl).toBeLessThanOrEqual(60_000);
    });

    it('NFR-ID02: rotation renews the TTL and the user index never expires before a session', async () => {
      const start = Date.now();
      const short = RefreshSession.start({
        familyId: 'family-a',
        userId: 'user-1',
        tokenHash: 'hash-a',
        now: new Date(start),
        ttlMs: 10_000,
      });
      const long = RefreshSession.start({
        familyId: 'family-b',
        userId: 'user-1',
        tokenHash: 'hash-b',
        now: new Date(start),
        ttlMs: 120_000,
      });
      await store.create(long);
      await store.create(short);
      expect(await redis.pttl(userSessionsKey('user-1'))).toBeGreaterThan(110_000);

      await store.replace(short, short.rotate('hash-a2', new Date(start), 300_000));

      expect(await redis.pttl(sessionKey('family-a'))).toBeGreaterThan(290_000);
      expect(await redis.pttl(userSessionsKey('user-1'))).toBeGreaterThan(290_000);
    });

    it('FR-ID05: of 20 simultaneous rotations of the same token, exactly one wins', async () => {
      const original = session('family-race', 'user-1', 'hash-0');
      await store.create(original);

      const results = await Promise.all(
        Array.from({ length: 20 }, (_, index) =>
          store.replace(original, original.rotate(`hash-${String(index + 1)}`, new Date(), 60_000)),
        ),
      );

      expect(results.filter(Boolean)).toHaveLength(1);
      const winner = results.indexOf(true) + 1;
      await expect(store.find('family-race')).resolves.toMatchObject({
        tokenHash: `hash-${String(winner)}`,
      });
    });

    it('FR-ID06: revoking a family also removes it from the user index', async () => {
      await store.create(session('family-1', 'user-1'));
      await store.create(session('family-2', 'user-1'));

      await store.revoke('family-1');

      expect(await redis.smembers(userSessionsKey('user-1'))).toEqual(['family-2']);
    });

    it('FR-ID06: revoking every session leaves no key of that user behind', async () => {
      await store.create(session('family-1', 'user-1'));
      await store.create(session('family-2', 'user-1'));
      await store.create(session('family-3', 'user-2'));

      await store.revokeAllForUser('user-1');

      expect((await redis.keys('*')).sort()).toEqual(
        [sessionKey('family-3'), userSessionsKey('user-2')].sort(),
      );
    });
  });
});
