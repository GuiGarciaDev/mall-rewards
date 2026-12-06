import { buildAccessKey, KeyEmission } from './access-key';
import type { FakeInvoice } from './invoice';

export interface SeedEntry {
  scenario: string;
  cnpj: string;
  number: number;
  issuedDaysAgo: number;
  totalAmount: string;
  cpf: string | null;
}

export interface Seed {
  stateCode: number;
  invoices: SeedEntry[];
}

const DAY_MS = 24 * 60 * 60 * 1000;
// The year and month of the key are those of the issue in Brazil (UTC-3 in most states).
const BRAZIL_OFFSET_MS = -3 * 60 * 60 * 1000;

/**
 * Issue dates are relative to the start, so the 30-day scenarios never go stale; each key is built
 * from its issue date, as a real one is.
 */
export function buildSeedInvoices(seed: Seed, now: Date): FakeInvoice[] {
  return seed.invoices.map((entry) => {
    const issuedAt = new Date(now.getTime() - entry.issuedDaysAgo * DAY_MS);
    const local = new Date(issuedAt.getTime() + BRAZIL_OFFSET_MS);
    return {
      accessKey: buildAccessKey({
        stateCode: seed.stateCode,
        year: local.getUTCFullYear(),
        month: local.getUTCMonth() + 1,
        cnpj: entry.cnpj,
        series: 1,
        number: entry.number,
        emission: KeyEmission.NORMAL,
        randomCode: entry.number * 7_919,
      }),
      cnpj: entry.cnpj,
      issuedAt,
      totalAmount: entry.totalAmount,
      cpf: entry.cpf,
      scenario: entry.scenario,
    };
  });
}
