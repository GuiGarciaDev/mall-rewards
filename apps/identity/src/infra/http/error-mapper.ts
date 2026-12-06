import {
  ConflictException,
  type HttpException,
  NotFoundException,
  UnauthorizedException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ProblemException } from '@mall/http';
import {
  InvalidCredentialsError,
  InvalidRefreshTokenError,
  LoginThrottledError,
  SessionNotFoundError,
  UserAlreadyExistsError,
  UserNotFoundError,
} from '../../application/errors';
import { DomainError } from '../../domain/errors';

export function mapIdentityError(error: unknown): HttpException | undefined {
  if (error instanceof DomainError) {
    return new UnprocessableEntityException(error.message);
  }
  if (error instanceof UserAlreadyExistsError) {
    return new ConflictException(error.message);
  }
  if (error instanceof InvalidCredentialsError) {
    return new UnauthorizedException(error.message);
  }
  if (error instanceof LoginThrottledError) {
    const seconds = Math.ceil(error.retryAfterMs / 1000);
    return new ProblemException(
      429,
      `Too many failed sign-in attempts. Try again in ${String(seconds)} s.`,
      { headers: { 'Retry-After': String(seconds) } },
    );
  }
  if (error instanceof InvalidRefreshTokenError) {
    return new UnauthorizedException('The refresh token is invalid or expired.');
  }
  if (error instanceof UserNotFoundError || error instanceof SessionNotFoundError) {
    return new NotFoundException(error.message);
  }
  return undefined;
}
