import {
  DomainError,
  InvalidRewardError,
  OutOfStockError,
  RewardNotAvailableError,
  UnexpectedSagaMessageError,
  VoucherAlreadyUsedError,
  VoucherExpiredError,
} from './errors';

describe('domain errors', () => {
  it.each([
    [new InvalidRewardError('why'), 'INVALID_REWARD', 'Invalid reward: why.'],
    [
      new RewardNotAvailableError(),
      'REWARD_NOT_AVAILABLE',
      'The reward is not available for redemption.',
    ],
    [new OutOfStockError(), 'OUT_OF_STOCK', 'The reward is out of stock.'],
    [new VoucherAlreadyUsedError(), 'VOUCHER_ALREADY_USED', 'The voucher was already used.'],
    [new VoucherExpiredError(), 'VOUCHER_EXPIRED', 'The voucher has expired.'],
    [
      new UnexpectedSagaMessageError('why'),
      'UNEXPECTED_SAGA_MESSAGE',
      'Unexpected saga message: why.',
    ],
  ])('%p has its code, message and name', (error: DomainError, code, message) => {
    expect(error).toBeInstanceOf(DomainError);
    expect(error.code).toBe(code);
    expect(error.message).toBe(message);
    expect(error.name).toBe(error.constructor.name);
  });
});
