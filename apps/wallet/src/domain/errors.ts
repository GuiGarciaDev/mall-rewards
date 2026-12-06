export abstract class DomainError extends Error {
  abstract readonly code: string;

  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

export class InvalidPointsError extends DomainError {
  readonly code = 'INVALID_POINTS';

  constructor(reason: string) {
    super(`Invalid points: ${reason}.`);
  }
}

export class InvalidAmountError extends DomainError {
  readonly code = 'INVALID_AMOUNT';

  constructor() {
    super('The amount must be a non-negative whole number of cents.');
  }
}

/** NFR-WA03 */
export class InsufficientBalanceError extends DomainError {
  readonly code = 'INSUFFICIENT_BALANCE';

  constructor() {
    super('The balance is not enough for this debit.');
  }
}

export class ReasonRequiredError extends DomainError {
  readonly code = 'REASON_REQUIRED';

  constructor() {
    super('An adjustment needs a reason of 1 to 500 characters.');
  }
}

export class InvalidMultiplierError extends DomainError {
  readonly code = 'INVALID_MULTIPLIER';

  constructor() {
    super('The multiplier must be a whole number of hundredths from 1 to 1000 (0.01× to 10×).');
  }
}

export class InvalidCategoryError extends DomainError {
  readonly code = 'INVALID_CATEGORY';

  constructor(readonly category: string) {
    super(`The store category ${category} does not exist.`);
  }
}

export class InvalidRulePeriodError extends DomainError {
  readonly code = 'INVALID_RULE_PERIOD';

  constructor(reason: string) {
    super(`Invalid rule period: ${reason}.`);
  }
}

/** ADR 0018: what a rule credited must not change after the fact. */
export class RuleNotEditableError extends DomainError {
  readonly code = 'RULE_NOT_EDITABLE';

  constructor(reason: string) {
    super(`The rule cannot be changed: ${reason}.`);
  }
}
