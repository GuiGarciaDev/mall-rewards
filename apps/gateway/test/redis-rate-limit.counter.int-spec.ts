import { eventually, startRedis } from '@mall/testing';
import type { StartedRedisContainer } from '@testcontainers/redis';
import { Redis } from 'ioredis';
import { rateLimitKey, RedisRateLimitCounter } from '../src/infra/redis/redis-rate-limit.counter';
import { rateLimitCounterContract } from './contracts/rate-limit-counter.contract';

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

rateLimitCounterContract('RedisRateLimitCounter', () => ({
  counter: () => new RedisRateLimitCounter(redis),
  endWindow: (key) =>
    eventually(
      async () => {
        expect(await redis.exists(rateLimitKey(key))).toBe(0);
      },
      { timeoutMs: 5_000 },
    ),
}));

describe('RedisRateLimitCounter', () => {
  it('NFR-GW01: stores the count under a namespaced key that expires with the window', async () => {
    await new RedisRateLimitCounter(redis).increment('login:ip:10.0.0.1', 60_000);

    expect(await redis.get('gateway:rate-limit:login:ip:10.0.0.1')).toBe('1');
    const ttl = await redis.pttl('gateway:rate-limit:login:ip:10.0.0.1');
    expect(ttl).toBeGreaterThan(59_000);
    expect(ttl).toBeLessThanOrEqual(60_000);
  });

  it('NFR-GW01: restores the expiry of a key that lost it, so a window never lasts forever', async () => {
    await redis.set('gateway:rate-limit:stuck', '5');

    const usage = await new RedisRateLimitCounter(redis).increment('stuck', 60_000);

    expect(usage).toEqual({ count: 6, resetInMs: 60_000 });
    expect(await redis.pttl('gateway:rate-limit:stuck')).toBeGreaterThan(0);
  });
});
