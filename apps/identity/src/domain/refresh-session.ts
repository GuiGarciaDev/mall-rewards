export interface RefreshSessionProps {
  familyId: string;
  userId: string;
  tokenHash: string;
  expiresAt: Date;
}

export type PresentedTokenStatus = 'current' | 'reused' | 'expired';

/**
 * One login session, identified by its refresh token family. Only the hash of the latest refresh
 * token is kept: any older token of the family that shows up again is a reuse.
 */
export class RefreshSession {
  private constructor(private readonly props: RefreshSessionProps) {}

  static start(input: {
    familyId: string;
    userId: string;
    tokenHash: string;
    now: Date;
    ttlMs: number;
  }): RefreshSession {
    return new RefreshSession({
      familyId: input.familyId,
      userId: input.userId,
      tokenHash: input.tokenHash,
      expiresAt: new Date(input.now.getTime() + input.ttlMs),
    });
  }

  static restore(props: RefreshSessionProps): RefreshSession {
    return new RefreshSession({ ...props });
  }

  get familyId(): string {
    return this.props.familyId;
  }

  get userId(): string {
    return this.props.userId;
  }

  get tokenHash(): string {
    return this.props.tokenHash;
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

  rotate(newTokenHash: string, now: Date, ttlMs: number): RefreshSession {
    return new RefreshSession({
      familyId: this.props.familyId,
      userId: this.props.userId,
      tokenHash: newTokenHash,
      expiresAt: new Date(now.getTime() + ttlMs),
    });
  }

  toProps(): RefreshSessionProps {
    return { ...this.props };
  }
}
