import {
  BadRequestException,
  ConflictException,
  type HttpException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  IdempotencyKeyReusedError,
  InvalidCursorError,
  RuleNotFoundError,
  RuleOverlapError,
  WalletNotFoundError,
} from '../../application/errors';
import { DomainError, RuleNotEditableError } from '../../domain/errors';

export function mapWalletError(error: unknown): HttpException | undefined {
  // What a rule credited must not change: the request conflicts with the rule as it is now.
  if (error instanceof RuleNotEditableError) {
    return new ConflictException(error.message);
  }
  if (error instanceof DomainError) {
    return new UnprocessableEntityException(error.message);
  }
  if (error instanceof WalletNotFoundError || error instanceof RuleNotFoundError) {
    return new NotFoundException(error.message);
  }
  if (error instanceof RuleOverlapError || error instanceof IdempotencyKeyReusedError) {
    return new ConflictException(error.message);
  }
  if (error instanceof InvalidCursorError) {
    return new BadRequestException(error.message);
  }
  return undefined;
}
