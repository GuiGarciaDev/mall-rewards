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
    [new WalletNotFoundError(), 'WalletNotFoundError', 'Wallet not found.'],
    [new RuleNotFoundError(), 'RuleNotFoundError', 'Earning rule not found.'],
    [
      new RuleOverlapError(),
      'RuleOverlapError',
      'Another rule of this category is in force during part of this period.',
    ],
    [
      new IdempotencyKeyReusedError(),
      'IdempotencyKeyReusedError',
      'This Idempotency-Key was already used for a different adjustment.',
    ],
    [new InvalidCursorError(), 'InvalidCursorError', 'The cursor is invalid.'],
    [new DebitNotFoundError('r-1'), 'DebitNotFoundError', 'No debit of redemption r-1 to reverse.'],
  ])('%s carries a stable name and message', (error, name, message) => {
    expect({ name: error.name, message: error.message }).toEqual({ name, message });
    expect(error).toBeInstanceOf(Error);
  });

  it('FR-WA07: keeps the redemption without a debit', () => {
    expect(new DebitNotFoundError('r-1').redemptionId).toBe('r-1');
  });
});
