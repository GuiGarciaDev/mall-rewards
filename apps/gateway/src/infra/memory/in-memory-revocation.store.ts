import type { Clock } from '@mall/kernel';
import type { RevocationStore } from '../../application/ports';
import type { Revocations } from '../../domain/revocation';

/** The denylist in memory, for the unit tests; it shares the contract suite of the Redis one. */
export class InMemoryRevocationStore implements RevocationStore {
  private readonly sessions = new Map<string, number>();
  private readonly users = new Map<string, { revokedAt: number; until: number }>();

  constructor(private readonly clock: Clock) {}

  find(userId: string, sessionId: string | null): Promise<Revocations> {
    const now = this.clock.now().getTime();
    const sessionUntil = sessionId === null ? undefined : this.sessions.get(sessionId);
    const user = this.users.get(userId);
    return Promise.resolve({
      sessionRevoked: sessionUntil !== undefined && sessionUntil > now,
      revokedBefore: user !== undefined && user.until > now ? new Date(user.revokedAt) : null,
    });
  }

  denySession(sessionId: string, until: Date): Promise<void> {
    this.sessions.set(sessionId, Math.max(this.sessions.get(sessionId) ?? 0, until.getTime()));
    return Promise.resolve();
  }

  denyIssuedBefore(userId: string, revokedAt: Date, until: Date): Promise<void> {
    const current = this.users.get(userId);
    if (current === undefined || revokedAt.getTime() > current.revokedAt) {
      this.users.set(userId, { revokedAt: revokedAt.getTime(), until: until.getTime() });
    } else {
      current.until = Math.max(current.until, until.getTime());
    }
    return Promise.resolve();
  }
}
