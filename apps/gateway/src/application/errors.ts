import type { ServiceName } from '../domain/routes';

export abstract class GatewayError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = new.target.name;
  }
}

export class MalformedPathError extends GatewayError {
  constructor() {
    super('The request path contains dot segments or encoded separators.');
  }
}

export class RouteNotFoundError extends GatewayError {
  constructor() {
    super('No service handles this path.');
  }
}

export class UnauthenticatedError extends GatewayError {}

export class ForbiddenError extends GatewayError {}

export class RateLimitExceededError extends GatewayError {
  constructor(readonly retryAfterSeconds: number) {
    super('Too many requests. Try again later.');
  }
}

export class ServiceNotConfiguredError extends GatewayError {
  constructor(readonly service: ServiceName) {
    super(`The ${service} service is not available.`);
  }
}

export class CircuitOpenError extends GatewayError {
  constructor(
    readonly service: ServiceName,
    readonly retryAfterSeconds: number,
  ) {
    super(`The ${service} service is temporarily unavailable.`);
  }
}

export class UpstreamTimeoutError extends GatewayError {
  constructor(readonly service: ServiceName) {
    super(`The ${service} service did not respond in time.`);
  }
}

export class UpstreamUnreachableError extends GatewayError {
  constructor(
    readonly service: ServiceName,
    options?: ErrorOptions,
  ) {
    super(`The ${service} service could not be reached.`, options);
  }
}
