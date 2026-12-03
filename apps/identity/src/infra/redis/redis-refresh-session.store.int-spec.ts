import type { StartedRedisContainer } from '@testcontainers/redis';
import type { Redis } from 'ioredis';
import {
  LIFETIME,
  refreshSessionStoreContract,
  session,
} from '../../../test/contracts/refresh-session-store.contract';
import { startRedisClient } from '../../../test/support';
import { RefreshSession, type SessionLifetime } from '../../domain/refresh-session';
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

    function startAt(
      familyId: string,
      now: number,
      lifetime: SessionLifetime,
      tokenHash = `hash-${familyId}`,
    ): RefreshSession {
      return RefreshSession.start({
        familyId,
        sessionId: `session-of-${familyId}`,
        userId: 'user-1',
        tokenHash,
        userAgent: null,
        now: new Date(now),
        lifetime,
      });
    }

    it('NFR-ID02: expires the session in Redis at the refresh token expiry', async () => {
      await store.create(
        startAt('family-ttl', Date.now(), { refreshTokenTtlMs: 60_000, maxLifetimeMs: 600_000 }),
      );

      const sessionTtl = await redis.pttl(sessionKey('family-ttl'));
      const indexTtl = await redis.pttl(userSessionsKey('user-1'));
      expect(sessionTtl).toBeGreaterThan(55_000);
      expect(sessionTtl).toBeLessThanOrEqual(60_000);
      expect(indexTtl).toBeGreaterThan(55_000);
      expect(indexTtl).toBeLessThanOrEqual(60_000);
    });

    it('NFR-ID02: rotation renews the TTL and the user index never expires before a session', async () => {
      const start = Date.now();
      const short = startAt('family-a', start, {
        refreshTokenTtlMs: 10_000,
        maxLifetimeMs: 600_000,
      });
      const long = startAt('family-b', start, {
        refreshTokenTtlMs: 120_000,
        maxLifetimeMs: 600_000,
      });
      await store.create(long);
      await store.create(short);
      expect(await redis.pttl(userSessionsKey('user-1'))).toBeGreaterThan(110_000);

      await store.replace(
        short,
        short.rotate('hash-a2', new Date(start), {
          refreshTokenTtlMs: 300_000,
          maxLifetimeMs: 600_000,
        }),
      );

      expect(await redis.pttl(sessionKey('family-a'))).toBeGreaterThan(290_000);
      expect(await redis.pttl(userSessionsKey('user-1'))).toBeGreaterThan(290_000);
    });

    it('NFR-ID07: the Redis TTL of a rotated session never goes past the end of the session', async () => {
      const lifetime = { refreshTokenTtlMs: 120_000, maxLifetimeMs: 60_000 };
      const original = startAt('family-end', Date.now() - 30_000, lifetime);
      await store.create(original);

      await store.replace(original, original.rotate('hash-2', new Date(), lifetime));

      const ttl = await redis.pttl(sessionKey('family-end'));
      expect(ttl).toBeGreaterThan(25_000);
      expect(ttl).toBeLessThanOrEqual(30_000);
    });

    it('FR-ID14: a family that already expired is left out of the list, though still indexed', async () => {
      const lifetime = { refreshTokenTtlMs: 60_000, maxLifetimeMs: 600_000 };
      await store.create(startAt('family-gone', Date.now(), lifetime));
      await store.create(startAt('family-kept', Date.now(), lifetime));
      await redis.del(sessionKey('family-gone'));

      const listed = await store.listForUser('user-1');

      expect(await redis.smembers(userSessionsKey('user-1'))).toContain('family-gone');
      expect(listed.map((found) => found.familyId)).toEqual(['family-kept']);
    });

    it('FR-ID14: a session stored before session metadata existed is not found', async () => {
      await redis.hset(sessionKey('family-old'), {
        userId: 'user-1',
        tokenHash: 'hash',
        expiresAt: String(Date.now() + 60_000),
      });

      await expect(store.find('family-old')).resolves.toBeNull();
    });

    it('NFR-ID06: revoking every session goes past one SCAN batch and leaves other keys alone', async () => {
      await Promise.all(
        Array.from({ length: 1_200 }, (_, index) =>
          store.create(session(`family-${String(index)}`, `user-${String(index % 7)}`)),
        ),
      );
      await redis.set('identity:something-else', 'kept');

      const revoked = await store.revokeEverySession();

      expect(revoked).toBe(1_200);
      expect(await redis.keys('*')).toEqual(['identity:something-else']);
    });

    it('FR-ID05: of 20 simultaneous rotations of the same token, exactly one wins', async () => {
      const original = session('family-race', 'user-1', 'hash-0');
      await store.create(original);

      const results = await Promise.all(
        Array.from({ length: 20 }, (_, index) =>
          store.replace(
            original,
            original.rotate(`hash-${String(index + 1)}`, new Date(), LIFETIME),
          ),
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
