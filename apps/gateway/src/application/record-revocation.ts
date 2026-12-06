import type { Clock } from '@mall/kernel';
import { revocationExpiry } from '../domain/revocation';
import type { RevocationStore } from './ports';

/**
 * Keeps the gateway's own copy of the session revocations Identity publishes (NFR-GW08, NFR-G02).
 * Both operations are idempotent and order-independent, so the consumer needs no inbox: a repeated
 * event writes the same entry again, and an older "logout from all sessions" never replaces a newer
 * one.
 */
export class RecordRevocation {
  constructor(
    private readonly store: RevocationStore,
    private readonly clock: Clock,
    private readonly accessTokenTtlMs: number,
  ) {}

  async sessionRevoked(input: { sessionId: string; revokedAt: Date }): Promise<void> {
    const until = this.stillRelevantUntil(input.revokedAt);
    if (until !== null) {
      await this.store.denySession(input.sessionId, until);
    }
  }

  async allSessionsRevoked(input: { userId: string; revokedAt: Date }): Promise<void> {
    const until = this.stillRelevantUntil(input.revokedAt);
    if (until !== null) {
      await this.store.denyIssuedBefore(input.userId, input.revokedAt, until);
    }
  }

  /** A revocation older than a token lifetime cannot apply to any token still valid. */
  private stillRelevantUntil(revokedAt: Date): Date | null {
    const until = revocationExpiry(revokedAt, this.accessTokenTtlMs);
    return until.getTime() > this.clock.now().getTime() ? until : null;
  }
}
