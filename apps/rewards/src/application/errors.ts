export class RewardNotFoundError extends Error {
  constructor() {
    super('Reward not found.');
    this.name = 'RewardNotFoundError';
  }
}

export class RedemptionNotFoundError extends Error {
  constructor() {
    super('Redemption not found.');
    this.name = 'RedemptionNotFoundError';
  }
}

export class VoucherNotFoundError extends Error {
  constructor() {
    super('Voucher not found.');
    this.name = 'VoucherNotFoundError';
  }
}

/** FR-RW01 FR-RW04: a store discount must name a store of the local copy that is active. */
export class UnknownStoreError extends Error {
  constructor(readonly storeId: string) {
    super(`The store ${storeId} is not an active store.`);
    this.name = 'UnknownStoreError';
  }
}

/** NFR-RW04: the Idempotency-Key already made a redemption of another reward. */
export class IdempotencyKeyReusedError extends Error {
  constructor() {
    super('This Idempotency-Key was already used for a redemption of another reward.');
    this.name = 'IdempotencyKeyReusedError';
  }
}

/** NFR-RW04: another request of the customer for the reward holds the lock. */
export class RedemptionInProgressError extends Error {
  constructor() {
    super('A redemption of this reward is already in progress; try again shortly.');
    this.name = 'RedemptionInProgressError';
  }
}

/** NFR-RW03: the change would leave the stock below zero or above the maximum. */
export class StockAdjustmentRejectedError extends Error {
  constructor() {
    super('The stock change would leave the stock below zero or above the maximum.');
    this.name = 'StockAdjustmentRejectedError';
  }
}

/** Raised by a transaction: the customer already has a redemption with this key. */
export class IdempotencyKeyTakenError extends Error {
  constructor() {
    super('The customer already used this Idempotency-Key.');
    this.name = 'IdempotencyKeyTakenError';
  }
}

/** Raised by a transaction: the voucher code drawn belongs to another voucher. */
export class VoucherCodeTakenError extends Error {
  constructor() {
    super('The voucher code is taken.');
    this.name = 'VoucherCodeTakenError';
  }
}

/**
 * Another transition of the redemption committed first. The work is discarded and retried: the
 * message is delivered again, or the next sweep sees the redemption as it is now.
 */
export class ConcurrentTransitionError extends Error {
  constructor(readonly redemptionId: string) {
    super(`Redemption ${redemptionId} changed meanwhile.`);
    this.name = 'ConcurrentTransitionError';
  }
}

/**
 * A debit answer for a redemption that does not exist, or of another customer. The redemption is
 * committed before its `DebitRequested`, so this is a bug: the message is retried and then
 * dead-lettered, where it shows.
 */
export class UnknownRedemptionError extends Error {
  constructor(readonly redemptionId: string) {
    super(`No redemption ${redemptionId} of this customer.`);
    this.name = 'UnknownRedemptionError';
  }
}
