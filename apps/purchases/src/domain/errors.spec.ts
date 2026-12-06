import {
  type DomainError,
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
      'InvalidInvoiceKeyError',
      () => new InvalidInvoiceKeyError('it must have 44 digits'),
      'INVALID_INVOICE_KEY',
      'The access key is invalid: it must have 44 digits.',
    ],
    [
      'InvalidQrCodeError',
      () => new InvalidQrCodeError('it has no p parameter'),
      'INVALID_QR_CODE',
      'The QR code is invalid: it has no p parameter.',
    ],
    ['InvalidCnpjError', () => new InvalidCnpjError(), 'INVALID_CNPJ', 'The CNPJ is invalid.'],
    [
      'InvalidAmountError',
      () => new InvalidAmountError(),
      'INVALID_AMOUNT',
      'The amount must be a non-negative whole number of cents.',
    ],
    [
      'InvalidStatusTransitionError',
      () => new InvalidStatusTransitionError('APPROVED', 'REJECTED'),
      'INVALID_STATUS_TRANSITION',
      'A purchase cannot move from APPROVED to REJECTED.',
    ],
    [
      'ReviewReasonRequiredError',
      () => new ReviewReasonRequiredError(),
      'REVIEW_REASON_REQUIRED',
      'A review decision needs a reason.',
    ],
    [
      'ReviewApprovalIncompleteError',
      () => new ReviewApprovalIncompleteError(),
      'REVIEW_APPROVAL_INCOMPLETE',
      'An approval needs a registered store and the amount of the invoice.',
    ],
    [
      'InvalidStoreNameError',
      () => new InvalidStoreNameError(),
      'INVALID_STORE_NAME',
      'The store name must have 1 to 120 characters.',
    ],
    [
      'InvalidStoreCategoryError',
      () => new InvalidStoreCategoryError('PETS'),
      'INVALID_STORE_CATEGORY',
      'The store category PETS does not exist.',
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

  it('FR-PU03 FR-PU08b: keeps the reason and the transition for the API to report', () => {
    expect(new InvalidInvoiceKeyError('x').reason).toBe('x');
    expect(new InvalidQrCodeError('y').reason).toBe('y');
    expect(new InvalidStatusTransitionError('PENDING', 'PENDING')).toMatchObject({
      from: 'PENDING',
      to: 'PENDING',
    });
  });
});
