export interface TokenSession {
  userId: string;
  sessionId: string | null;
  /** The `iat` claim: whole seconds. */
  issuedAt: Date;
}

export interface Revocations {
  sessionRevoked: boolean;
  /** The latest "logout from all sessions" of the user, if one is still relevant. */
  revokedBefore: Date | null;
}

export const NO_REVOCATIONS: Revocations = { sessionRevoked: false, revokedBefore: null };

const SECOND_MS = 1_000;

/**
 * NFR-GW08. The revocation time is compared in whole seconds, like `iat`: a token issued earlier in
 * the same second as the revocation passes this check, and a login made right after it works. Such
 * a token is still caught by its `sid`, since logout from all sessions also revokes each session.
 */
export function isRevoked(token: TokenSession, revocations: Revocations): boolean {
  if (revocations.sessionRevoked) {
    return true;
  }
  if (revocations.revokedBefore === null) {
    return false;
  }
  const revokedAtSecond = Math.floor(revocations.revokedBefore.getTime() / SECOND_MS) * SECOND_MS;
  return token.issuedAt.getTime() < revokedAtSecond;
}

/**
 * How long a revocation must be remembered: until the last access token it can apply to expires,
 * one token lifetime after the revocation. After that, those tokens fail on their own.
 */
export function revocationExpiry(revokedAt: Date, accessTokenTtlMs: number): Date {
  return new Date(revokedAt.getTime() + accessTokenTtlMs);
}
