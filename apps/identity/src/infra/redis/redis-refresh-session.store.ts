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
redis.call('HSET', KEYS[1], 'tokenHash', ARGV[2], 'expiresAt', ARGV[3], 'lastUsedAt', ARGV[4])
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
        sessionId: session.sessionId,
        userId: session.userId,
        tokenHash: session.tokenHash,
        userAgent: session.userAgent ?? '',
        startedAt: String(session.startedAt.getTime()),
        lastUsedAt: String(session.lastUsedAt.getTime()),
        expiresAt: String(expiresAt),
      })
      .pexpireat(sessionKey(session.familyId), expiresAt)
      .sadd(usersKey, session.familyId)
      .pexpireat(usersKey, expiresAt, 'GT')
      .pexpireat(usersKey, expiresAt, 'NX')
      .exec();
  }

  async find(familyId: string): Promise<RefreshSession | null> {
    return toSession(familyId, await this.redis.hgetall(sessionKey(familyId)));
  }

  async listForUser(userId: string): Promise<RefreshSession[]> {
    const familyIds = await this.redis.smembers(userSessionsKey(userId));
    if (familyIds.length === 0) {
      return [];
    }
    const pipeline = this.redis.pipeline();
    for (const familyId of familyIds) {
      pipeline.hgetall(sessionKey(familyId));
    }
    const results = (await pipeline.exec()) ?? [];
    // A family whose hash already expired is still in the index until the index itself expires.
    return familyIds
      .map((familyId, index) =>
        toSession(familyId, (results[index]?.[1] ?? {}) as Record<string, string>),
      )
      .filter((session): session is RefreshSession => session !== null);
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
      String(next.lastUsedAt.getTime()),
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

  async revokeEverySession(): Promise<number> {
    const revoked = await this.deleteMatching(sessionKey('*'));
    await this.deleteMatching(userSessionsKey('*'));
    return revoked;
  }

  private async deleteMatching(pattern: string): Promise<number> {
    let deleted = 0;
    for await (const keys of this.redis.scanStream({ match: pattern, count: SCAN_BATCH })) {
      const batch = keys as string[];
      if (batch.length > 0) {
        deleted += await this.redis.del(...batch);
      }
    }
    return deleted;
  }

  async revokeAllForUser(userId: string): Promise<void> {
    const familyIds = await this.redis.smembers(userSessionsKey(userId));
    await this.redis
      .multi()
      .del(userSessionsKey(userId), ...familyIds.map(sessionKey))
      .exec();
  }
}

const SCAN_BATCH = 500;

function toSession(familyId: string, fields: Record<string, string>): RefreshSession | null {
  const { sessionId, userId, tokenHash, userAgent, startedAt, lastUsedAt, expiresAt } = fields;
  // Sessions written before session metadata existed lack these fields; their users sign in again.
  if (
    sessionId === undefined ||
    userId === undefined ||
    tokenHash === undefined ||
    startedAt === undefined ||
    lastUsedAt === undefined ||
    expiresAt === undefined
  ) {
    return null;
  }
  return RefreshSession.restore({
    familyId,
    sessionId,
    userId,
    tokenHash,
    userAgent: userAgent === undefined || userAgent === '' ? null : userAgent,
    startedAt: new Date(Number(startedAt)),
    lastUsedAt: new Date(Number(lastUsedAt)),
    expiresAt: new Date(Number(expiresAt)),
  });
}
