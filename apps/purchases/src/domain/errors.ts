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

export class ReviewApprovalIncompleteError extends DomainError {
  readonly code = 'REVIEW_APPROVAL_INCOMPLETE';

  constructor() {
    super('An approval needs a registered store and the amount of the invoice.');
  }
}

export class InvalidStoreNameError extends DomainError {
  readonly code = 'INVALID_STORE_NAME';

  constructor() {
    super('The store name must have 1 to 120 characters.');
  }
}

export class InvalidStoreCategoryError extends DomainError {
  readonly code = 'INVALID_STORE_CATEGORY';

  constructor(readonly category: string) {
    super(`The store category ${category} does not exist.`);
  }
}
