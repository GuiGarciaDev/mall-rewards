import { bucketsFor, decide, type RateLimitPolicy } from '../domain/rate-limit';
import { isRevoked, type Revocations } from '../domain/revocation';
import { RateLimitExceededError, UnauthenticatedError } from './errors';
import type {
  AccessTokenVerifier,
  Headers,
  RateLimitCounter,
  RevocationStore,
  VerifiedUser,
  WarningLog,
} from './ports';

export interface GuardedRequest {
  method: string;
  path: string;
  headers: Headers;
  clientIp: string;
}

const BEARER = /^Bearer ([A-Za-z0-9._~+/-]+=*)$/;

/**
 * What every request through the gateway passes before any service is called: the access token of
 * a protected route (FR-GW02, FR-GW03, NFR-GW08), then the rate limits (NFR-GW01).
 */
export class RequestGuard {
  constructor(
    private readonly tokens: AccessTokenVerifier,
    private readonly revocations: RevocationStore,
    private readonly rateLimits: RateLimitCounter,
    private readonly policy: RateLimitPolicy,
    private readonly log: WarningLog,
  ) {}

  /** The user of a protected route, or undefined for a public one. */
  async admit(request: GuardedRequest, isPublic: false): Promise<VerifiedUser>;
  async admit(request: GuardedRequest, isPublic: boolean): Promise<VerifiedUser | undefined>;
  async admit(request: GuardedRequest, isPublic: boolean): Promise<VerifiedUser | undefined> {
    const user = isPublic ? undefined : await this.authenticate(request.headers);
    await this.enforceRateLimits(request, user);
    return user;
  }

  private async authenticate(headers: Headers): Promise<VerifiedUser> {
    const authorization = headers['authorization'];
    const token = typeof authorization === 'string' ? BEARER.exec(authorization)?.[1] : undefined;
    if (token === undefined) {
      throw new UnauthenticatedError('A bearer access token is required.');
    }
    let user: VerifiedUser;
    try {
      user = await this.tokens.verify(token);
    } catch {
      throw new UnauthenticatedError('The access token is invalid or expired.');
    }
    const revocations = await this.revocationsOf(user);
    if (revocations !== null && isRevoked({ userId: user.id, ...user }, revocations)) {
      throw new UnauthenticatedError('The access token was revoked.');
    }
    return user;
  }

  // Fails open, like the rate limit: without the denylist a revoked token works until it expires,
  // at most one token lifetime, which is how every token behaved before revocations were relayed.
  private async revocationsOf(user: VerifiedUser): Promise<Revocations | null> {
    try {
      return await this.revocations.find(user.id, user.sessionId);
    } catch (error) {
      this.log.warn({ err: error }, 'revocation list unavailable, token accepted');
      return null;
    }
  }

  // Fails open: the limits protect capacity, and Identity locks accounts on repeated failed logins
  // on its own, so an unavailable Redis must not take the whole API down.
  private async enforceRateLimits(
    request: GuardedRequest,
    user: VerifiedUser | undefined,
  ): Promise<void> {
    const buckets = bucketsFor(
      {
        method: request.method,
        path: request.path,
        clientIp: request.clientIp,
        userId: user?.id,
      },
      this.policy,
    );

    for (const { key, rule } of buckets) {
      let usage;
      try {
        usage = await this.rateLimits.increment(key, rule.windowMs);
      } catch (error) {
        this.log.warn({ err: error }, 'rate limit unavailable, request allowed');
        return;
      }
      const decision = decide(rule, usage);
      if (!decision.allowed) {
        throw new RateLimitExceededError(decision.retryAfterSeconds);
      }
    }
  }
}
