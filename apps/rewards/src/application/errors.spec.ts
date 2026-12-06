import {
  ConcurrentTransitionError,
  IdempotencyKeyReusedError,
  IdempotencyKeyTakenError,
  RedemptionInProgressError,
  RedemptionNotFoundError,
  RewardNotFoundError,
  StockAdjustmentRejectedError,
  UnknownRedemptionError,
  UnknownStoreError,
  VoucherCodeTakenError,
  VoucherNotFoundError,
} from './errors';

describe('application errors', () => {
  it.each([
    ['RewardNotFoundError', () => new RewardNotFoundError(), 'Reward not found.'],
    ['RedemptionNotFoundError', () => new RedemptionNotFoundError(), 'Redemption not found.'],
    ['VoucherNotFoundError', () => new VoucherNotFoundError(), 'Voucher not found.'],
    [
      'UnknownStoreError',
      () => new UnknownStoreError('s1'),
      'The store s1 is not an active store.',
    ],
    [
      'IdempotencyKeyReusedError',
      () => new IdempotencyKeyReusedError(),
      'This Idempotency-Key was already used for a redemption of another reward.',
    ],
    [
      'RedemptionInProgressError',
      () => new RedemptionInProgressError(),
      'A redemption of this reward is already in progress; try again shortly.',
    ],
    [
      'StockAdjustmentRejectedError',
      () => new StockAdjustmentRejectedError(),
      'The stock change would leave the stock below zero or above the maximum.',
    ],
    [
      'IdempotencyKeyTakenError',
      () => new IdempotencyKeyTakenError(),
      'The customer already used this Idempotency-Key.',
    ],
    ['VoucherCodeTakenError', () => new VoucherCodeTakenError(), 'The voucher code is taken.'],
    [
      'ConcurrentTransitionError',
      () => new ConcurrentTransitionError('r1'),
      'Redemption r1 changed meanwhile.',
    ],
    [
      'UnknownRedemptionError',
      () => new UnknownRedemptionError('r1'),
      'No redemption r1 of this customer.',
    ],
  ])('%s has its name and message', (name, build: () => Error, message) => {
    const error = build();

    expect({ name: error.name, message: error.message }).toEqual({ name, message });
    expect(error).toBeInstanceOf(Error);
  });
});
