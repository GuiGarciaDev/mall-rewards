import type { Redis } from 'ioredis';
import type { RevocationStore } from '../../application/ports';
import type { Revocations } from '../../domain/revocation';

export const revokedSessionKey = (sessionId: string) => `gateway:revoked-session:${sessionId}`;
export const revokedBeforeKey = (userId: string) => `gateway:revoked-before:${userId}`;

// Keeps the latest revocation time, so a repeated or late event never moves it back.
const KEEP_LATEST = `
local current = tonumber(redis.call('GET', KEYS[1]) or '-1')
if tonumber(ARGV[1]) > current then
  redis.call('SET', KEYS[1], ARGV[1], 'PXAT', ARGV[2])
else
  redis.call('PEXPIREAT', KEYS[1], ARGV[2], 'GT')
end
return 1
`;

/**
 * The denylist in the gateway's own Redis (NFR-G02, NFR-G31). Every entry expires with the last
 * access token it can apply to, and its expiry is longer than any rate limit window, so the
 * `volatile-ttl` eviction of that Redis drops rate limit counters first.
 */
export class RedisRevocationStore implements RevocationStore {
  constructor(private readonly redis: Redis) {}

  async find(userId: string, sessionId: string | null): Promise<Revocations> {
    const [revokedBefore, sessionRevoked] = await this.redis.mget(
      revokedBeforeKey(userId),
      sessionId === null ? revokedBeforeKey(userId) : revokedSessionKey(sessionId),
    );
    return {
      sessionRevoked: sessionId !== null && sessionRevoked !== null,
      revokedBefore:
        revokedBefore === null || revokedBefore === undefined
          ? null
          : new Date(Number(revokedBefore)),
    };
  }

  async denySession(sessionId: string, until: Date): Promise<void> {
    const key = revokedSessionKey(sessionId);
    await this.redis
      .multi()
      .set(key, '1', 'PXAT', until.getTime(), 'NX')
      .pexpireat(key, until.getTime(), 'GT')
      .exec();
  }

  async denyIssuedBefore(userId: string, revokedAt: Date, until: Date): Promise<void> {
    await this.redis.eval(
      KEEP_LATEST,
      1,
      revokedBeforeKey(userId),
      String(revokedAt.getTime()),
      String(until.getTime()),
    );
  }
}
