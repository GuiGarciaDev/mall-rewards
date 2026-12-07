import {
  type DomainError,
  InsufficientBalanceError,
  InvalidAmountError,
  InvalidCategoryError,
  InvalidMultiplierError,
  InvalidPointsError,
  InvalidRulePeriodError,
  ReasonRequiredError,
  RuleNotEditableError,
} from './errors';

describe('domain errors', () => {
  it.each([
    [
      'InvalidPointsError',
      () => new InvalidPointsError('they must be positive'),
      'INVALID_POINTS',
      'Invalid points: they must be positive.',
    ],
    [
      'InvalidAmountError',
      () => new InvalidAmountError(),
      'INVALID_AMOUNT',
      'The amount must be a non-negative whole number of cents.',
    ],
    [
      'InsufficientBalanceError',
      () => new InsufficientBalanceError(),
      'INSUFFICIENT_BALANCE',
      'The balance is not enough for this debit.',
    ],
    [
      'ReasonRequiredError',
      () => new ReasonRequiredError(),
      'REASON_REQUIRED',
      'An adjustment needs a reason of 1 to 500 characters.',
    ],
    [
      'InvalidMultiplierError',
      () => new InvalidMultiplierError(),
      'INVALID_MULTIPLIER',
      'The multiplier must be a whole number of hundredths from 1 to 1000 (0.01× to 10×).',
    ],
    [
      'InvalidCategoryError',
      () => new InvalidCategoryError('PETS'),
      'INVALID_CATEGORY',
      'The store category PETS does not exist.',
    ],
    [
      'InvalidRulePeriodError',
      () => new InvalidRulePeriodError('it ends too soon'),
      'INVALID_RULE_PERIOD',
      'Invalid rule period: it ends too soon.',
    ],
    [
      'RuleNotEditableError',
      () => new RuleNotEditableError('it has ended'),
      'RULE_NOT_EDITABLE',
      'The rule cannot be changed: it has ended.',
    ],
  ])(
    'NFR-G20: %s carries a stable code and message',
    (name, build: () => DomainError, code, message) => {
      const error = build();

      expect({ name: error.name, code: error.code, message: error.message }).toEqual({
        name,
        code,
        message,
      });
      expect(error).toBeInstanceOf(Error);
    },
  );

  it('keeps the unknown category for the API to report', () => {
    expect(new InvalidCategoryError('PETS').category).toBe('PETS');
  });
});
