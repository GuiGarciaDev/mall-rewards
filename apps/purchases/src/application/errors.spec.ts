import {
  CustomerNotKnownYetError,
  DailySubmissionLimitError,
  InvoiceOfAnotherCustomerError,
  PurchaseNotFoundError,
  StoreAlreadyRegisteredError,
  StoreChangedConcurrentlyError,
  StoreNotFoundError,
} from './errors';

describe('application errors', () => {
  it.each([
    ['PurchaseNotFoundError', () => new PurchaseNotFoundError(), 'Purchase not found.'],
    [
      'InvoiceOfAnotherCustomerError',
      () => new InvoiceOfAnotherCustomerError(),
      'This invoice was already submitted by another customer.',
    ],
    [
      'DailySubmissionLimitError',
      () => new DailySubmissionLimitError(10, 5_000),
      'The limit of 10 invoices a day was reached.',
    ],
    ['StoreNotFoundError', () => new StoreNotFoundError(), 'Store not found.'],
    [
      'StoreAlreadyRegisteredError',
      () => new StoreAlreadyRegisteredError(),
      'A store with this CNPJ is already registered.',
    ],
    [
      'StoreChangedConcurrentlyError',
      () => new StoreChangedConcurrentlyError(),
      'The store was changed by someone else meanwhile. Read it again and retry.',
    ],
    [
      'CustomerNotKnownYetError',
      () => new CustomerNotKnownYetError('customer-1'),
      'Customer customer-1 is not known yet.',
    ],
  ])(
    'FR-PU09 FR-PU11 FR-PU12: %s has its name and message',
    (name, build: () => Error, message) => {
      const error = build();

      expect(error).toBeInstanceOf(Error);
      expect({ name: error.name, message: error.message }).toEqual({ name, message });
    },
  );

  it('FR-PU12: the limit error carries the limit and the time until the next day', () => {
    expect(new DailySubmissionLimitError(10, 5_000)).toMatchObject({
      limit: 10,
      retryAfterMs: 5_000,
    });
  });
});
