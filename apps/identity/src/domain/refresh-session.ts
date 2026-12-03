export interface SessionLifetime {
  refreshTokenTtlMs: number;
  /** No refresh extends a session past this time after it started (NFR-ID07). */
  maxLifetimeMs: number;
}

export interface RefreshSessionProps {
  familyId: string;
  sessionId: string;
  userId: string;
  tokenHash: string;
  userAgent: string | null;
  startedAt: Date;
  lastUsedAt: Date;
  expiresAt: Date;
}

export type PresentedTokenStatus = 'current' | 'reused' | 'expired';

export const USER_AGENT_MAX_LENGTH = 256;

/**
 * One login session, identified by its refresh token family. Only the hash of the latest refresh
 * token is kept: any older token of the family that shows up again is a reuse.
 *
 * The family id travels only inside the refresh token; the session id is the public name of the
 * session, the one access tokens and the sessions API show, so knowing it never lets anyone
 * present the family.
 */
export class RefreshSession {
  private constructor(private readonly props: RefreshSessionProps) {}

  static start(input: {
    familyId: string;
    sessionId: string;
    userId: string;
    tokenHash: string;
    userAgent: string | null;
    now: Date;
    lifetime: SessionLifetime;
  }): RefreshSession {
    return new RefreshSession({
      familyId: input.familyId,
      sessionId: input.sessionId,
      userId: input.userId,
      tokenHash: input.tokenHash,
      userAgent: normalizeUserAgent(input.userAgent),
      startedAt: input.now,
      lastUsedAt: input.now,
      expiresAt: expiry(input.now, input.now, input.lifetime),
    });
  }

  static restore(props: RefreshSessionProps): RefreshSession {
    return new RefreshSession({ ...props });
  }

  get familyId(): string {
    return this.props.familyId;
  }

  get sessionId(): string {
    return this.props.sessionId;
  }

  get userId(): string {
    return this.props.userId;
  }

  get tokenHash(): string {
    return this.props.tokenHash;
  }

  get userAgent(): string | null {
    return this.props.userAgent;
  }

  get startedAt(): Date {
    return this.props.startedAt;
  }

  get lastUsedAt(): Date {
    return this.props.lastUsedAt;
  }

  get expiresAt(): Date {
    return this.props.expiresAt;
  }

  statusOf(presentedTokenHash: string, now: Date): PresentedTokenStatus {
    if (presentedTokenHash !== this.props.tokenHash) {
      return 'reused';
    }
    return now.getTime() >= this.props.expiresAt.getTime() ? 'expired' : 'current';
  }

  rotate(newTokenHash: string, now: Date, lifetime: SessionLifetime): RefreshSession {
    return new RefreshSession({
      ...this.props,
      tokenHash: newTokenHash,
      lastUsedAt: now,
      expiresAt: expiry(this.props.startedAt, now, lifetime),
    });
  }

  toProps(): RefreshSessionProps {
    return { ...this.props };
  }
}

function expiry(startedAt: Date, now: Date, lifetime: SessionLifetime): Date {
  return new Date(
    Math.min(
      now.getTime() + lifetime.refreshTokenTtlMs,
      startedAt.getTime() + lifetime.maxLifetimeMs,
    ),
  );
}

function normalizeUserAgent(raw: string | null): string | null {
  if (raw === null) {
    return null;
  }
  const printable = raw.replace(/\p{Cc}/gu, '').trim();
  return printable === '' ? null : printable.slice(0, USER_AGENT_MAX_LENGTH);
}
