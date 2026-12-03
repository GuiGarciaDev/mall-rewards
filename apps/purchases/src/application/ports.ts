import type { InvoiceKey } from '../domain/invoice-key';
import type { InvoiceLookup } from '../domain/validation-policy';

/** NFR-PU01: SEFAZ as Purchases sees it. Technical failures come back as `unavailable`. */
export interface InvoiceValidatorPort {
  lookup(key: InvoiceKey): Promise<InvoiceLookup>;
}
