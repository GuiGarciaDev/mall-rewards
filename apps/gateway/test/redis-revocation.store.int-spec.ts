import { eventually, startRedis } from '@mall/testing';
import type { StartedRedisContainer } from '@testcontainers/redis';
import { Redis } from 'ioredis';
import {
  RedisRevocationStore,
  revokedBeforeKey,
  revokedSessionKey,
} from '../src/infra/redis/redis-revocation.store';
import { revocationStoreContract } from './contracts/revocation-store.contract';

let container: StartedRedisContainer;
let redis: Redis;

beforeAll(async () => {
  container = await startRedis();
  redis = new Redis(container.getConnectionUrl());
});

beforeEach(async () => {
  await redis.flushall();
});

afterAll(async () => {
  redis.disconnect();
  await container.stop();
});

revocationStoreContract('RedisRevocationStore', () => ({
  store: () => new RedisRevocationStore(redis),
  now: () => new Date(),
  passTime: (until) =>
    eventually(
      () => {
        expect(Date.now()).toBeGreaterThan(until.getTime() + 50);
      },
      { timeoutMs: 5_000 },
    ),
}));

describe('RedisRevocationStore', () => {
  it('NFR-GW08: stores namespaced entries that expire when the last token they apply to does', async () => {
    const until = new Date(Date.now() + 900_000);
    const store = new RedisRevocationStore(redis);

    await store.denySession('session-1', until);
    await store.denyIssuedBefore('user-1', new Date('2026-12-01T12:00:00.123Z'), until);

    expect(await redis.get(revokedSessionKey('session-1'))).toBe('1');
    expect(await redis.get(revokedBeforeKey('user-1'))).toBe(
      String(new Date('2026-12-01T12:00:00.123Z').getTime()),
    );
    expect(await redis.pexpiretime(revokedSessionKey('session-1'))).toBe(until.getTime());
    expect(await redis.pexpiretime(revokedBeforeKey('user-1'))).toBe(until.getTime());
  });
});
