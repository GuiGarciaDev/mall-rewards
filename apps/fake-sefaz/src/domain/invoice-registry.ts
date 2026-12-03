import type { FakeInvoice } from './invoice';

/** NFR-FS03: in memory, loaded from the seed, and back to it on reset. */
export class InvoiceRegistry {
  private invoices = new Map<string, FakeInvoice>();
  private lookups = 0;

  constructor(private readonly loadSeed: () => FakeInvoice[]) {
    this.reset();
  }

  find(accessKey: string): FakeInvoice | undefined {
    return this.invoices.get(accessKey);
  }

  /** Returns false when the key is already registered. */
  register(invoice: FakeInvoice): boolean {
    if (this.invoices.has(invoice.accessKey)) {
      return false;
    }
    this.invoices.set(invoice.accessKey, invoice);
    return true;
  }

  list(): FakeInvoice[] {
    return [...this.invoices.values()];
  }

  countLookup(): void {
    this.lookups += 1;
  }

  get lookupCount(): number {
    return this.lookups;
  }

  reset(): void {
    this.invoices = new Map(this.loadSeed().map((invoice) => [invoice.accessKey, invoice]));
    this.lookups = 0;
  }
}
