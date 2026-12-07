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
    [
      'InvalidRewardError',
      () => new InvalidRewardError('why'),
      'INVALID_REWARD',
      'Invalid reward: why.',
    ],
    [
      'RewardNotAvailableError',
      () => new RewardNotAvailableError(),
      'REWARD_NOT_AVAILABLE',
      'The reward is not available for redemption.',
    ],
    ['OutOfStockError', () => new OutOfStockError(), 'OUT_OF_STOCK', 'The reward is out of stock.'],
    [
      'VoucherAlreadyUsedError',
      () => new VoucherAlreadyUsedError(),
      'VOUCHER_ALREADY_USED',
      'The voucher was already used.',
    ],
    [
      'VoucherExpiredError',
      () => new VoucherExpiredError(),
      'VOUCHER_EXPIRED',
      'The voucher has expired.',
    ],
    [
      'UnexpectedSagaMessageError',
      () => new UnexpectedSagaMessageError('why'),
      'UNEXPECTED_SAGA_MESSAGE',
      'Unexpected saga message: why.',
    ],
  ])('%s has its name, code and message', (name, build: () => DomainError, code, message) => {
    const error = build();

    expect(error).toBeInstanceOf(DomainError);
    expect({ name: error.name, code: error.code, message: error.message }).toEqual({
      name,
      code,
      message,
    });
  });
});
