import {
  ConflictException,
  type HttpException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ProblemException } from '@mall/http';
import { BrokerUnavailableError } from '@mall/messaging';
import {
  DailySubmissionLimitError,
  InvoiceOfAnotherCustomerError,
  PurchaseNotFoundError,
  StoreAlreadyRegisteredError,
  StoreChangedConcurrentlyError,
  StoreNotFoundError,
} from '../../application/errors';
import { DomainError, InvalidStatusTransitionError } from '../../domain/errors';

export function mapPurchasesError(error: unknown): HttpException | undefined {
  // A review of a purchase already decided conflicts with that decision.
  if (error instanceof InvalidStatusTransitionError) {
    return new ConflictException(error.message);
  }
  if (error instanceof DomainError) {
    return new UnprocessableEntityException(error.message);
  }
  if (error instanceof PurchaseNotFoundError || error instanceof StoreNotFoundError) {
    return new NotFoundException(error.message);
  }
  if (
    error instanceof InvoiceOfAnotherCustomerError ||
    error instanceof StoreAlreadyRegisteredError ||
    error instanceof StoreChangedConcurrentlyError
  ) {
    return new ConflictException(error.message);
  }
  if (error instanceof DailySubmissionLimitError) {
    return new ProblemException(429, error.message, {
      headers: { 'Retry-After': String(Math.ceil(error.retryAfterMs / 1000)) },
    });
  }
  if (error instanceof BrokerUnavailableError) {
    return new ProblemException(503, 'The message broker is unavailable. Try again later.');
  }
  return undefined;
}
