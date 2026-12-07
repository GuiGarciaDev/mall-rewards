import {
  DebitNotFoundError,
  IdempotencyKeyReusedError,
  InvalidCursorError,
  RuleNotFoundError,
  RuleOverlapError,
  WalletNotFoundError,
} from './errors';

describe('application errors', () => {
  it.each([
    ['WalletNotFoundError', () => new WalletNotFoundError(), 'Wallet not found.'],
    ['RuleNotFoundError', () => new RuleNotFoundError(), 'Earning rule not found.'],
    [
      'RuleOverlapError',
      () => new RuleOverlapError(),
      'Another rule of this category is in force during part of this period.',
    ],
    [
      'IdempotencyKeyReusedError',
      () => new IdempotencyKeyReusedError(),
      'This Idempotency-Key was already used for a different adjustment.',
    ],
    ['InvalidCursorError', () => new InvalidCursorError(), 'The cursor is invalid.'],
    [
      'DebitNotFoundError',
      () => new DebitNotFoundError('r-1'),
      'No debit of redemption r-1 to reverse.',
    ],
  ])('%s carries a stable name and message', (name, build: () => Error, message) => {
    const error = build();

    expect({ name: error.name, message: error.message }).toEqual({ name, message });
    expect(error).toBeInstanceOf(Error);
  });

  it('FR-WA07: keeps the redemption without a debit', () => {
    expect(new DebitNotFoundError('r-1').redemptionId).toBe('r-1');
  });
});
