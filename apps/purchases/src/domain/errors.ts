export abstract class DomainError extends Error {
  abstract readonly code: string;

  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

export class InvalidInvoiceKeyError extends DomainError {
  readonly code = 'INVALID_INVOICE_KEY';

  constructor(readonly reason: string) {
    super(`The access key is invalid: ${reason}.`);
  }
}

export class InvalidQrCodeError extends DomainError {
  readonly code = 'INVALID_QR_CODE';

  constructor(readonly reason: string) {
    super(`The QR code is invalid: ${reason}.`);
  }
}

export class InvalidCnpjError extends DomainError {
  readonly code = 'INVALID_CNPJ';

  constructor() {
    super('The CNPJ is invalid.');
  }
}

export class InvalidAmountError extends DomainError {
  readonly code = 'INVALID_AMOUNT';

  constructor() {
    super('The amount must be a non-negative whole number of cents.');
  }
}

export class InvalidStatusTransitionError extends DomainError {
  readonly code = 'INVALID_STATUS_TRANSITION';

  constructor(
    readonly from: string,
    readonly to: string,
  ) {
    super(`A purchase cannot move from ${from} to ${to}.`);
  }
}

export class ReviewReasonRequiredError extends DomainError {
  readonly code = 'REVIEW_REASON_REQUIRED';

  constructor() {
    super('A review decision needs a reason.');
  }
}
