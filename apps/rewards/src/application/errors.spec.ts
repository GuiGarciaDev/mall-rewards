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
    [new RewardNotFoundError(), 'Reward not found.'],
    [new RedemptionNotFoundError(), 'Redemption not found.'],
    [new VoucherNotFoundError(), 'Voucher not found.'],
    [new UnknownStoreError('s1'), 'The store s1 is not an active store.'],
    [
      new IdempotencyKeyReusedError(),
      'This Idempotency-Key was already used for a redemption of another reward.',
    ],
    [
      new RedemptionInProgressError(),
      'A redemption of this reward is already in progress; try again shortly.',
    ],
    [
      new StockAdjustmentRejectedError(),
      'The stock change would leave the stock below zero or above the maximum.',
    ],
    [new IdempotencyKeyTakenError(), 'The customer already used this Idempotency-Key.'],
    [new VoucherCodeTakenError(), 'The voucher code is taken.'],
    [new ConcurrentTransitionError('r1'), 'Redemption r1 changed meanwhile.'],
    [new UnknownRedemptionError('r1'), 'No redemption r1 of this customer.'],
  ])('%p has its message and name', (error: Error, message) => {
    expect(error.message).toBe(message);
    expect(error.name).toBe(error.constructor.name);
  });
});
