import type { FakeInvoice } from './invoice';
import { InvoiceRegistry } from './invoice-registry';

function invoice(accessKey: string, scenario = 'seed'): FakeInvoice {
  return {
    accessKey,
    cnpj: '11222333000181',
    issuedAt: new Date('2026-12-14T12:00:00.000Z'),
    totalAmount: '10.00',
    cpf: null,
    scenario,
  };
}

describe('InvoiceRegistry', () => {
  let registry: InvoiceRegistry;

  beforeEach(() => {
    registry = new InvoiceRegistry(() => [invoice('A'), invoice('B')]);
  });

  it('NFR-FS03: starts with the seed', () => {
    expect(registry.list().map((item) => item.accessKey)).toEqual(['A', 'B']);
    expect(registry.find('A')).toEqual(invoice('A'));
    expect(registry.find('C')).toBeUndefined();
  });

  it('FR-FS03: registers a new invoice and refuses a key already registered', () => {
    expect(registry.register(invoice('C', 'runtime'))).toBe(true);
    expect(registry.register(invoice('C', 'other'))).toBe(false);
    expect(registry.register(invoice('A', 'other'))).toBe(false);

    expect(registry.find('C')?.scenario).toBe('runtime');
    expect(registry.find('A')?.scenario).toBe('seed');
  });

  it('NFR-FS03: counts lookups', () => {
    registry.countLookup();
    registry.countLookup();

    expect(registry.lookupCount).toBe(2);
  });

  it('NFR-FS03: reset goes back to the seed and clears the count', () => {
    registry.register(invoice('C'));
    registry.countLookup();

    registry.reset();

    expect(registry.list().map((item) => item.accessKey)).toEqual(['A', 'B']);
    expect(registry.lookupCount).toBe(0);
  });
});
