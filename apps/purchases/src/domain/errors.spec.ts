import {
  InvalidAmountError,
  InvalidCnpjError,
  InvalidInvoiceKeyError,
  InvalidQrCodeError,
  InvalidStatusTransitionError,
  InvalidStoreCategoryError,
  InvalidStoreNameError,
  ReviewApprovalIncompleteError,
  ReviewReasonRequiredError,
} from './errors';

describe('domain errors', () => {
  it.each([
    [
      new InvalidInvoiceKeyError('it must have 44 digits'),
      'InvalidInvoiceKeyError',
      'INVALID_INVOICE_KEY',
      'The access key is invalid: it must have 44 digits.',
    ],
    [
      new InvalidQrCodeError('it has no p parameter'),
      'InvalidQrCodeError',
      'INVALID_QR_CODE',
      'The QR code is invalid: it has no p parameter.',
    ],
    [new InvalidCnpjError(), 'InvalidCnpjError', 'INVALID_CNPJ', 'The CNPJ is invalid.'],
    [
      new InvalidAmountError(),
      'InvalidAmountError',
      'INVALID_AMOUNT',
      'The amount must be a non-negative whole number of cents.',
    ],
    [
      new InvalidStatusTransitionError('APPROVED', 'REJECTED'),
      'InvalidStatusTransitionError',
      'INVALID_STATUS_TRANSITION',
      'A purchase cannot move from APPROVED to REJECTED.',
    ],
    [
      new ReviewReasonRequiredError(),
      'ReviewReasonRequiredError',
      'REVIEW_REASON_REQUIRED',
      'A review decision needs a reason.',
    ],
    [
      new ReviewApprovalIncompleteError(),
      'ReviewApprovalIncompleteError',
      'REVIEW_APPROVAL_INCOMPLETE',
      'An approval needs a registered store and the amount of the invoice.',
    ],
    [
      new InvalidStoreNameError(),
      'InvalidStoreNameError',
      'INVALID_STORE_NAME',
      'The store name must have 1 to 120 characters.',
    ],
    [
      new InvalidStoreCategoryError('PETS'),
      'InvalidStoreCategoryError',
      'INVALID_STORE_CATEGORY',
      'The store category PETS does not exist.',
    ],
  ])('NFR-G20: %s carries a stable code and message', (error, name, code, message) => {
    expect({ name: error.name, code: error.code, message: error.message }).toEqual({
      name,
      code,
      message,
    });
    expect(error).toBeInstanceOf(Error);
  });

  it('FR-PU03 FR-PU08b: keeps the reason and the transition for the API to report', () => {
    expect(new InvalidInvoiceKeyError('x').reason).toBe('x');
    expect(new InvalidQrCodeError('y').reason).toBe('y');
    expect(new InvalidStatusTransitionError('PENDING', 'PENDING')).toMatchObject({
      from: 'PENDING',
      to: 'PENDING',
    });
  });
});
