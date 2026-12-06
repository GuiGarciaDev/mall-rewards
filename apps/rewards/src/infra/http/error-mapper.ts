import {
  ConflictException,
  type HttpException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  IdempotencyKeyReusedError,
  RedemptionInProgressError,
  RedemptionNotFoundError,
  RewardNotFoundError,
  StockAdjustmentRejectedError,
  UnknownStoreError,
  VoucherNotFoundError,
} from '../../application/errors';
import { DomainError, OutOfStockError, VoucherAlreadyUsedError } from '../../domain/errors';

export function mapRewardsError(error: unknown): HttpException | undefined {
  // The request is valid; it lost to the state of the reward or of the voucher.
  if (error instanceof OutOfStockError || error instanceof VoucherAlreadyUsedError) {
    return new ConflictException(error.message);
  }
  if (error instanceof DomainError || error instanceof UnknownStoreError) {
    return new UnprocessableEntityException(error.message);
  }
  if (
    error instanceof RewardNotFoundError ||
    error instanceof RedemptionNotFoundError ||
    error instanceof VoucherNotFoundError
  ) {
    return new NotFoundException(error.message);
  }
  if (
    error instanceof IdempotencyKeyReusedError ||
    error instanceof RedemptionInProgressError ||
    error instanceof StockAdjustmentRejectedError
  ) {
    return new ConflictException(error.message);
  }
  return undefined;
}
