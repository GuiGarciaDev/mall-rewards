export class PurchaseNotFoundError extends Error {
  constructor() {
    super('Purchase not found.');
    this.name = 'PurchaseNotFoundError';
  }
}

/** FR-PU11 */
export class InvoiceOfAnotherCustomerError extends Error {
  constructor() {
    super('This invoice was already submitted by another customer.');
    this.name = 'InvoiceOfAnotherCustomerError';
  }
}

/** FR-PU12 */
export class DailySubmissionLimitError extends Error {
  constructor(
    readonly limit: number,
    readonly retryAfterMs: number,
  ) {
    super(`The limit of ${String(limit)} invoices a day was reached.`);
    this.name = 'DailySubmissionLimitError';
  }
}

export class StoreNotFoundError extends Error {
  constructor() {
    super('Store not found.');
    this.name = 'StoreNotFoundError';
  }
}

export class StoreAlreadyRegisteredError extends Error {
  constructor() {
    super('A store with this CNPJ is already registered.');
    this.name = 'StoreAlreadyRegisteredError';
  }
}

export class StoreChangedConcurrentlyError extends Error {
  constructor() {
    super('The store was changed by someone else meanwhile. Read it again and retry.');
    this.name = 'StoreChangedConcurrentlyError';
  }
}

/**
 * The validation of a purchase needs the customer's CPF, which arrives with `UserRegistered`. The
 * submission may come first; the message is then retried until the copy exists.
 */
export class CustomerNotKnownYetError extends Error {
  constructor(readonly customerId: string) {
    super(`Customer ${customerId} is not known yet.`);
    this.name = 'CustomerNotKnownYetError';
  }
}
