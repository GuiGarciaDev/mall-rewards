export class WalletNotFoundError extends Error {
  constructor() {
    super('Wallet not found.');
    this.name = 'WalletNotFoundError';
  }
}

export class RuleNotFoundError extends Error {
  constructor() {
    super('Earning rule not found.');
    this.name = 'RuleNotFoundError';
  }
}

/** FR-WA03: the category already has a rule for part of that period. */
export class RuleOverlapError extends Error {
  constructor() {
    super('Another rule of this category is in force during part of this period.');
    this.name = 'RuleOverlapError';
  }
}

/** FR-WA09: the Idempotency-Key already made a different adjustment. */
export class IdempotencyKeyReusedError extends Error {
  constructor() {
    super('This Idempotency-Key was already used for a different adjustment.');
    this.name = 'IdempotencyKeyReusedError';
  }
}

export class InvalidCursorError extends Error {
  constructor() {
    super('The cursor is invalid.');
    this.name = 'InvalidCursorError';
  }
}

/**
 * FR-WA07. Rewards cancels a redemption only after its debit, so a cancellation without one is a
 * bug: the message is retried and then dead-lettered, where it shows, instead of acked silently.
 */
export class DebitNotFoundError extends Error {
  constructor(readonly redemptionId: string) {
    super(`No debit of redemption ${redemptionId} to reverse.`);
    this.name = 'DebitNotFoundError';
  }
}
