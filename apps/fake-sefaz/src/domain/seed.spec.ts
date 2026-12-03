import seedFile from '../seed/invoices.json';
import { cnpjOf, isValidAccessKey } from './access-key';
import { buildSeedInvoices, type SeedEntry } from './seed';

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-12-15T12:00:00.000Z');

function entry(overrides: Partial<SeedEntry> = {}): SeedEntry {
  return {
    scenario: 'approved',
    cnpj: '11222333000181',
    number: 1,
    issuedDaysAgo: 1,
    totalAmount: '10.00',
    cpf: null,
    ...overrides,
  };
}

describe('buildSeedInvoices', () => {
  it('FR-FS02: dates each invoice relative to the start and keeps its data', () => {
    const invoices = buildSeedInvoices(
      { stateCode: 35, invoices: [entry({ issuedDaysAgo: 31, cpf: '52998224725' })] },
      NOW,
    );
    const keys = invoices.map((invoice) => invoice.accessKey);

    expect(invoices).toEqual([
      {
        accessKey: expect.stringMatching(/^352611/),
        cnpj: '11222333000181',
        issuedAt: new Date(NOW.getTime() - 31 * DAY),
        totalAmount: '10.00',
        cpf: '52998224725',
        scenario: 'approved',
      },
    ]);
    expect(keys.map(isValidAccessKey)).toEqual([true]);
    expect(keys.map(cnpjOf)).toEqual(['11222333000181']);
  });

  it.each([
    ['2026-12-01T02:59:59.999Z', '2611'],
    ['2026-12-01T03:00:00.000Z', '2612'],
  ])('FR-FS02: an invoice issued at %s carries the Brazilian month %s in its key', (now, yymm) => {
    const [invoice] = buildSeedInvoices(
      { stateCode: 35, invoices: [entry({ issuedDaysAgo: 0 })] },
      new Date(now),
    );

    expect(invoice?.accessKey.slice(2, 6)).toBe(yymm);
  });

  it('FR-FS02: gives every entry a different key', () => {
    const invoices = buildSeedInvoices(
      { stateCode: 35, invoices: [entry({ number: 1 }), entry({ number: 2 })] },
      NOW,
    );

    expect(new Set(invoices.map((invoice) => invoice.accessKey)).size).toBe(2);
  });

  it('FR-FS02: the seed file covers the found-invoice scenarios of FR-PU05 to FR-PU07', () => {
    const invoices = buildSeedInvoices(seedFile, NOW);

    expect(invoices.map((invoice) => invoice.scenario).sort()).toEqual([
      'approved',
      'approved-with-customer-cpf',
      'cpf-mismatch',
      'issued-29-days-ago',
      'issued-31-days-ago',
      'unregistered-store',
    ]);
    expect(invoices.every((invoice) => isValidAccessKey(invoice.accessKey))).toBe(true);
    expect(new Set(invoices.map((invoice) => invoice.accessKey)).size).toBe(invoices.length);
  });
});
