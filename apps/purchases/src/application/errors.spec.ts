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
    [new PurchaseNotFoundError(), 'PurchaseNotFoundError', 'Purchase not found.'],
    [
      new InvoiceOfAnotherCustomerError(),
      'InvoiceOfAnotherCustomerError',
      'This invoice was already submitted by another customer.',
    ],
    [
      new DailySubmissionLimitError(10, 5_000),
      'DailySubmissionLimitError',
      'The limit of 10 invoices a day was reached.',
    ],
    [new StoreNotFoundError(), 'StoreNotFoundError', 'Store not found.'],
    [
      new StoreAlreadyRegisteredError(),
      'StoreAlreadyRegisteredError',
      'A store with this CNPJ is already registered.',
    ],
    [
      new StoreChangedConcurrentlyError(),
      'StoreChangedConcurrentlyError',
      'The store was changed by someone else meanwhile. Read it again and retry.',
    ],
    [
      new CustomerNotKnownYetError('customer-1'),
      'CustomerNotKnownYetError',
      'Customer customer-1 is not known yet.',
    ],
  ])('FR-PU09 FR-PU11 FR-PU12: %s has its name and message', (error, name, message) => {
    expect(error).toBeInstanceOf(Error);
    expect({ name: error.name, message: error.message }).toEqual({ name, message });
  });

  it('FR-PU12: the limit error carries the limit and the time until the next day', () => {
    expect(new DailySubmissionLimitError(10, 5_000)).toMatchObject({
      limit: 10,
      retryAfterMs: 5_000,
    });
  });
});
