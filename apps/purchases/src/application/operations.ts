import type { Customer, CustomerDirectory, ValidationDeadLetters } from './ports';

/** FR-ID12 seen from Purchases: keeps the CPF the validation compares with (FR-PU05). */
export class RecordCustomer {
  constructor(private readonly customers: CustomerDirectory) {}

  execute(customer: Customer): Promise<void> {
    return this.customers.register(customer);
  }
}

/** FR-PU15 */
export class ReprocessValidationDeadLetters {
  constructor(private readonly deadLetters: ValidationDeadLetters) {}

  count(): Promise<number> {
    return this.deadLetters.count();
  }

  reprocess(limit: number): Promise<number> {
    return this.deadLetters.reprocess(limit);
  }
}
