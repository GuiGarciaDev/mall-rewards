import {
  InvalidAmountError,
  InvalidCnpjError,
  InvalidInvoiceKeyError,
  InvalidQrCodeError,
  InvalidStatusTransitionError,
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
