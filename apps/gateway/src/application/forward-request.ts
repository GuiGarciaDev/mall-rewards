import { CircuitBreaker, type CircuitBreakerSettings, type Clock } from '@mall/kernel';
import { bucketsFor, decide, type RateLimitPolicy } from '../domain/rate-limit';
import { isRevoked, type Revocations } from '../domain/revocation';
import { hasUnsafeSegment, resolveRoute, type ServiceName } from '../domain/routes';
import {
  CircuitOpenError,
  MalformedPathError,
  RateLimitExceededError,
  RouteNotFoundError,
  ServiceNotConfiguredError,
  UnauthenticatedError,
} from './errors';
import type {
  AccessTokenVerifier,
  GatewayRequest,
  Headers,
  RateLimitCounter,
  RevocationStore,
  UpstreamClient,
  UpstreamResponse,
  VerifiedUser,
  WarningLog,
} from './ports';

export interface ForwardingSettings {
  upstreams: Readonly<Partial<Record<ServiceName, string>>>;
  upstreamTimeoutMs: number;
  rateLimits: RateLimitPolicy;
  circuitBreaker: CircuitBreakerSettings;
}

const BEARER = /^Bearer ([A-Za-z0-9._~+/-]+=*)$/;

export class ForwardRequest {
  private readonly breakers = new Map<ServiceName, CircuitBreaker>();

  constructor(
    private readonly settings: ForwardingSettings,
    private readonly tokens: AccessTokenVerifier,
    private readonly revocations: RevocationStore,
    private readonly rateLimits: RateLimitCounter,
    private readonly upstream: UpstreamClient,
    private readonly clock: Clock,
    private readonly log: WarningLog,
  ) {}

  async execute(request: GatewayRequest): Promise<UpstreamResponse> {
    if (hasUnsafeSegment(request.path)) {
      throw new MalformedPathError();
    }
    const route = resolveRoute(request.method, request.path);
    if (route === undefined) {
      throw new RouteNotFoundError();
    }

    const user = route.isPublic ? undefined : await this.authenticate(request.headers);
    await this.enforceRateLimits(request, user);

    const baseUrl = this.settings.upstreams[route.service];
    if (baseUrl === undefined) {
      throw new ServiceNotConfiguredError(route.service);
    }

    const breaker = this.breakerFor(route.service);
    const permit = breaker.acquire();
    if (!permit.allowed) {
      throw new CircuitOpenError(route.service, Math.max(1, Math.ceil(permit.retryAfterMs / 1000)));
    }

    let response: UpstreamResponse;
    try {
      response = await this.upstream.send(
        {
          service: route.service,
          baseUrl,
          method: request.method,
          pathAndQuery: `${route.upstreamPath}${request.query}`,
          headers: request.headers,
          body: request.body,
        },
        this.settings.upstreamTimeoutMs,
      );
    } catch (error) {
      breaker.recordFailure();
      throw error;
    }

    if (response.status >= 500) {
      breaker.recordFailure();
    } else {
      breaker.recordSuccess();
    }
    return response;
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
    request: GatewayRequest,
    user: VerifiedUser | undefined,
  ): Promise<void> {
    const buckets = bucketsFor(
      {
        method: request.method,
        path: request.path,
        clientIp: request.clientIp,
        userId: user?.id,
      },
      this.settings.rateLimits,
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

  private breakerFor(service: ServiceName): CircuitBreaker {
    let breaker = this.breakers.get(service);
    if (breaker === undefined) {
      breaker = new CircuitBreaker(this.settings.circuitBreaker, this.clock);
      this.breakers.set(service, breaker);
    }
    return breaker;
  }
}
