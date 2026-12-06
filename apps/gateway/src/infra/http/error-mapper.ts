import type { HttpException } from '@nestjs/common';
import { ProblemException } from '@mall/http';
import {
  CircuitOpenError,
  ForbiddenError,
  MalformedPathError,
  RateLimitExceededError,
  RouteNotFoundError,
  ServiceNotConfiguredError,
  UnauthenticatedError,
  UpstreamTimeoutError,
  UpstreamUnreachableError,
} from '../../application/errors';

export function mapGatewayError(error: unknown): HttpException | undefined {
  if (error instanceof MalformedPathError) {
    return new ProblemException(400, error.message);
  }
  if (error instanceof UnauthenticatedError) {
    return new ProblemException(401, error.message, { headers: { 'WWW-Authenticate': 'Bearer' } });
  }
  if (error instanceof ForbiddenError) {
    return new ProblemException(403, error.message);
  }
  if (error instanceof RouteNotFoundError) {
    return new ProblemException(404, error.message);
  }
  if (error instanceof RateLimitExceededError) {
    return new ProblemException(429, error.message, {
      headers: { 'Retry-After': String(error.retryAfterSeconds) },
    });
  }
  if (error instanceof CircuitOpenError) {
    return new ProblemException(503, error.message, {
      headers: { 'Retry-After': String(error.retryAfterSeconds) },
    });
  }
  if (error instanceof ServiceNotConfiguredError) {
    return new ProblemException(503, error.message);
  }
  if (error instanceof UpstreamUnreachableError) {
    return new ProblemException(502, error.message);
  }
  if (error instanceof UpstreamTimeoutError) {
    return new ProblemException(504, error.message);
  }
  return undefined;
}
