import type { InvoiceValidatorPort } from '../../application/ports';
import type { InvoiceKey } from '../../domain/invoice-key';
import type { InvoiceLookup, SefazInvoice } from '../../domain/validation-policy';

export class InMemoryInvoiceValidator implements InvoiceValidatorPort {
  private readonly invoices = new Map<string, SefazInvoice>();
  private available = true;

  register(key: InvoiceKey, invoice: SefazInvoice): void {
    this.invoices.set(key.value, invoice);
  }

  setAvailable(available: boolean): void {
    this.available = available;
  }

  lookup(key: InvoiceKey): Promise<InvoiceLookup> {
    if (!this.available) {
      return Promise.resolve({ status: 'unavailable' });
    }
    const invoice = this.invoices.get(key.value);
    return Promise.resolve(
      invoice === undefined ? { status: 'not-found' } : { status: 'found', invoice },
    );
  }
}
