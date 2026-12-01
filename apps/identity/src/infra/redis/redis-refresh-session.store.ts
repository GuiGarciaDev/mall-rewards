import type { Redis } from 'ioredis';
import type { RefreshSessionStore } from '../../application/ports';
import { RefreshSession } from '../../domain/refresh-session';

const PREFIX = 'identity';

export const sessionKey = (familyId: string) => `${PREFIX}:refresh-session:${familyId}`;
export const userSessionsKey = (userId: string) => `${PREFIX}:user-sessions:${userId}`;

// Compare-and-swap: two requests rotating the same token must not both succeed.
const REPLACE_IF_CURRENT = `
if redis.call('HGET', KEYS[1], 'tokenHash') ~= ARGV[1] then
  return 0
end
redis.call('HSET', KEYS[1], 'tokenHash', ARGV[2], 'expiresAt', ARGV[3])
redis.call('PEXPIREAT', KEYS[1], ARGV[3])
redis.call('PEXPIREAT', KEYS[2], ARGV[3], 'GT')
return 1
`;

export class RedisRefreshSessionStore implements RefreshSessionStore {
  constructor(private readonly redis: Redis) {}

  async create(session: RefreshSession): Promise<void> {
    const expiresAt = session.expiresAt.getTime();
    const usersKey = userSessionsKey(session.userId);
    await this.redis
      .multi()
      .hset(sessionKey(session.familyId), {
        userId: session.userId,
        tokenHash: session.tokenHash,
        expiresAt: String(expiresAt),
      })
      .pexpireat(sessionKey(session.familyId), expiresAt)
      .sadd(usersKey, session.familyId)
      .pexpireat(usersKey, expiresAt, 'GT')
      .pexpireat(usersKey, expiresAt, 'NX')
      .exec();
  }

  async find(familyId: string): Promise<RefreshSession | null> {
    const fields = await this.redis.hgetall(sessionKey(familyId));
    const { userId, tokenHash, expiresAt } = fields;
    if (userId === undefined || tokenHash === undefined || expiresAt === undefined) {
      return null;
    }
    return RefreshSession.restore({
      familyId,
      userId,
      tokenHash,
      expiresAt: new Date(Number(expiresAt)),
    });
  }

  async replace(current: RefreshSession, next: RefreshSession): Promise<boolean> {
    const replaced = await this.redis.eval(
      REPLACE_IF_CURRENT,
      2,
      sessionKey(current.familyId),
      userSessionsKey(current.userId),
      current.tokenHash,
      next.tokenHash,
      String(next.expiresAt.getTime()),
    );
    return replaced === 1;
  }

  async revoke(familyId: string): Promise<void> {
    const userId = await this.redis.hget(sessionKey(familyId), 'userId');
    const transaction = this.redis.multi().del(sessionKey(familyId));
    if (userId !== null) {
      transaction.srem(userSessionsKey(userId), familyId);
    }
    await transaction.exec();
  }

  async revokeAllForUser(userId: string): Promise<void> {
    const familyIds = await this.redis.smembers(userSessionsKey(userId));
    await this.redis
      .multi()
      .del(userSessionsKey(userId), ...familyIds.map(sessionKey))
      .exec();
  }
}
