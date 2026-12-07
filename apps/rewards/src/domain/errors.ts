export abstract class DomainError extends Error {
  abstract readonly code: string;

  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

/** FR-RW01: a reward that breaks a rule of its type or of every reward. */
export class InvalidRewardError extends DomainError {
  readonly code = 'INVALID_REWARD';

  constructor(reason: string) {
    super(`Invalid reward: ${reason}.`);
  }
}

/** FR-RW05: inactive, outside its display period, or of a store that is not active. */
export class RewardNotAvailableError extends DomainError {
  readonly code = 'REWARD_NOT_AVAILABLE';

  constructor() {
    super('The reward is not available for redemption.');
  }
}

/** NFR-RW03 */
export class OutOfStockError extends DomainError {
  readonly code = 'OUT_OF_STOCK';

  constructor() {
    super('The reward is out of stock.');
  }
}

/** FR-RW09 */
export class VoucherAlreadyUsedError extends DomainError {
  readonly code = 'VOUCHER_ALREADY_USED';

  constructor() {
    super('The voucher was already used.');
  }
}

/** FR-RW09 */
export class VoucherExpiredError extends DomainError {
  readonly code = 'VOUCHER_EXPIRED';

  constructor() {
    super('The voucher has expired.');
  }
}

/** A message of the saga that the redemption's state cannot have produced: a bug, not a race. */
export class UnexpectedSagaMessageError extends DomainError {
  readonly code = 'UNEXPECTED_SAGA_MESSAGE';

  constructor(reason: string) {
    super(`Unexpected saga message: ${reason}.`);
  }
}
