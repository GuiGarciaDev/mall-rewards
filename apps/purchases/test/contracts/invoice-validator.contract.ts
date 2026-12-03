import type { InvoiceValidatorPort } from '../../src/application/ports';
import { InvoiceKey } from '../../src/domain/invoice-key';
import { buildKey, STORE_CNPJ } from '../invoice-keys';

export interface RegisteredInvoice {
  issuedAt: Date;
  totalAmount: string;
  cpf: string | null;
}

export interface InvoiceValidatorHarness {
  validator: InvoiceValidatorPort;
  /** Makes SEFAZ know the invoice, as the real one does once the issuer transmits it. */
  register(key: InvoiceKey, invoice: RegisteredInvoice): Promise<void>;
}

const KEY = InvoiceKey.parse(buildKey({ number: '000700001', emission: '9' }));
const OTHER_KEY = InvoiceKey.parse(buildKey({ number: '000700002' }));

/** Shared by the in-memory fake and the HTTP adapter against the real fake-sefaz. */
export function invoiceValidatorContract(create: () => Promise<InvoiceValidatorHarness>): void {
  let harness: InvoiceValidatorHarness;

  beforeEach(async () => {
    harness = await create();
  });

  it('NFR-PU01: an invoice SEFAZ does not know is not found', async () => {
    await expect(harness.validator.lookup(KEY)).resolves.toEqual({ status: 'not-found' });
  });

  it('NFR-PU01: finds a known invoice with its issuer, issue date, total and buyer CPF', async () => {
    await harness.register(KEY, {
      issuedAt: new Date('2026-12-10T13:45:00.000Z'),
      totalAmount: '1234.5',
      cpf: '52998224725',
    });

    const lookup = await harness.validator.lookup(KEY);

    expect(lookup).toMatchObject({
      status: 'found',
      invoice: {
        cnpj: { value: STORE_CNPJ },
        issuedAt: new Date('2026-12-10T13:45:00.000Z'),
        total: { cents: 123_450 },
        buyerCpf: '52998224725',
      },
    });
  });

  it('FR-PU08b NFR-PU01: an invoice registered after a not-found lookup is found by the next one', async () => {
    const before = await harness.validator.lookup(KEY);
    await harness.register(KEY, {
      issuedAt: new Date('2026-12-10T13:45:00.000Z'),
      totalAmount: '10.00',
      cpf: null,
    });

    const after = await harness.validator.lookup(KEY);

    expect(before).toEqual({ status: 'not-found' });
    expect(after).toMatchObject({ status: 'found', invoice: { buyerCpf: null } });
    await expect(harness.validator.lookup(OTHER_KEY)).resolves.toEqual({ status: 'not-found' });
  });
}
