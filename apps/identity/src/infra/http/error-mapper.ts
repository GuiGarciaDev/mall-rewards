import {
  ConflictException,
  type HttpException,
  NotFoundException,
  UnauthorizedException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  InvalidCredentialsError,
  InvalidRefreshTokenError,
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
  if (error instanceof InvalidRefreshTokenError) {
    return new UnauthorizedException('The refresh token is invalid or expired.');
  }
  if (error instanceof UserNotFoundError || error instanceof SessionNotFoundError) {
    return new NotFoundException(error.message);
  }
  return undefined;
}
