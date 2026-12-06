import type { RateLimitPolicy } from '../domain/rate-limit';
import { hasUnsafeSegment, resolveRoute, type ServiceName } from '../domain/routes';
import type { CircuitBreakerSettings } from '@mall/kernel';
import { MalformedPathError, RouteNotFoundError } from './errors';
import type { GatewayRequest, UpstreamResponse } from './ports';
import type { RequestGuard } from './request-guard';
import type { UpstreamCalls } from './upstream-calls';

export interface ForwardingSettings {
  upstreams: Readonly<Partial<Record<ServiceName, string>>>;
  upstreamTimeoutMs: number;
  rateLimits: RateLimitPolicy;
  circuitBreaker: CircuitBreakerSettings;
}

/** FR-GW01: routes a request by prefix to its service, once the guard admitted it. */
export class ForwardRequest {
  constructor(
    private readonly upstreamTimeoutMs: number,
    private readonly guard: RequestGuard,
    private readonly calls: UpstreamCalls,
  ) {}

  async execute(request: GatewayRequest): Promise<UpstreamResponse> {
    if (hasUnsafeSegment(request.path)) {
      throw new MalformedPathError();
    }
    const route = resolveRoute(request.method, request.path);
    if (route === undefined) {
      throw new RouteNotFoundError();
    }

    await this.guard.admit(request, route.isPublic);

    return this.calls.send(
      route.service,
      {
        method: request.method,
        pathAndQuery: `${route.upstreamPath}${request.query}`,
        headers: request.headers,
        body: request.body,
      },
      this.upstreamTimeoutMs,
    );
  }
}
