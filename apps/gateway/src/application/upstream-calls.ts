import {
  CircuitBreaker,
  type CircuitBreakerSettings,
  type CircuitState,
  type Clock,
} from '@mall/kernel';
import { SERVICE_NAMES, type ServiceName } from '../domain/routes';
import { CircuitOpenError, ServiceNotConfiguredError } from './errors';
import type { Headers, UpstreamClient, UpstreamResponse } from './ports';

export interface UpstreamSettings {
  upstreams: Readonly<Partial<Record<ServiceName, string>>>;
  circuitBreaker: CircuitBreakerSettings;
}

export interface ServiceCall {
  method: string;
  pathAndQuery: string;
  headers: Headers;
  body: Buffer | undefined;
}

/**
 * Calls a service through its circuit breaker (NFR-GW02). One breaker per service, shared by the
 * proxy, the BFF and the documentation, so a failing service is seen by all of them at once.
 */
export class UpstreamCalls {
  private readonly breakers = new Map<ServiceName, CircuitBreaker>();

  constructor(
    private readonly settings: UpstreamSettings,
    private readonly upstream: UpstreamClient,
    private readonly clock: Clock,
  ) {}

  async send(
    service: ServiceName,
    call: ServiceCall,
    timeoutMs: number,
  ): Promise<UpstreamResponse> {
    const baseUrl = this.settings.upstreams[service];
    if (baseUrl === undefined) {
      throw new ServiceNotConfiguredError(service);
    }

    const breaker = this.breakerFor(service);
    const permit = breaker.acquire();
    if (!permit.allowed) {
      throw new CircuitOpenError(service, Math.max(1, Math.ceil(permit.retryAfterMs / 1000)));
    }

    let response: UpstreamResponse;
    try {
      response = await this.upstream.send({ service, baseUrl, ...call }, timeoutMs);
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

  /** The breaker state of every configured service, for the metrics. */
  circuitStates(): Map<ServiceName, CircuitState> {
    return new Map(
      SERVICE_NAMES.filter((service) => this.settings.upstreams[service] !== undefined).map(
        (service) => [service, this.breakers.get(service)?.state ?? 'closed'],
      ),
    );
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
