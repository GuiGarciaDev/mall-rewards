import {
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
      new InvalidPointsError('they must be positive'),
      'InvalidPointsError',
      'INVALID_POINTS',
      'Invalid points: they must be positive.',
    ],
    [
      new InvalidAmountError(),
      'InvalidAmountError',
      'INVALID_AMOUNT',
      'The amount must be a non-negative whole number of cents.',
    ],
    [
      new InsufficientBalanceError(),
      'InsufficientBalanceError',
      'INSUFFICIENT_BALANCE',
      'The balance is not enough for this debit.',
    ],
    [
      new ReasonRequiredError(),
      'ReasonRequiredError',
      'REASON_REQUIRED',
      'An adjustment needs a reason of 1 to 500 characters.',
    ],
    [
      new InvalidMultiplierError(),
      'InvalidMultiplierError',
      'INVALID_MULTIPLIER',
      'The multiplier must be a whole number of hundredths from 1 to 1000 (0.01× to 10×).',
    ],
    [
      new InvalidCategoryError('PETS'),
      'InvalidCategoryError',
      'INVALID_CATEGORY',
      'The store category PETS does not exist.',
    ],
    [
      new InvalidRulePeriodError('it ends too soon'),
      'InvalidRulePeriodError',
      'INVALID_RULE_PERIOD',
      'Invalid rule period: it ends too soon.',
    ],
    [
      new RuleNotEditableError('it has ended'),
      'RuleNotEditableError',
      'RULE_NOT_EDITABLE',
      'The rule cannot be changed: it has ended.',
    ],
  ])('NFR-G20: %s carries a stable code and message', (error, name, code, message) => {
    expect({ name: error.name, code: error.code, message: error.message }).toEqual({
      name,
      code,
      message,
    });
    expect(error).toBeInstanceOf(Error);
  });

  it('keeps the unknown category for the API to report', () => {
    expect(new InvalidCategoryError('PETS').category).toBe('PETS');
  });
});
