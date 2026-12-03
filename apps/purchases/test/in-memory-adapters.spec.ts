import { buildKey, STORE_CNPJ } from './invoice-keys';
import { Cnpj } from '../src/domain/cnpj';
import { InvoiceKey } from '../src/domain/invoice-key';
import { Money } from '../src/domain/money';
import { InMemoryInvoiceValidator } from '../src/infra/memory/in-memory-invoice.validator';
import { invoiceValidatorContract } from './contracts/invoice-validator.contract';

describe('InMemoryInvoiceValidator', () => {
  invoiceValidatorContract(() => {
    const validator = new InMemoryInvoiceValidator();
    return Promise.resolve({
      validator,
      register: (key, invoice) => {
        validator.register(key, {
          cnpj: key.issuerCnpj,
          issuedAt: invoice.issuedAt,
          total: Money.fromDecimal(invoice.totalAmount),
          buyerCpf: invoice.cpf,
        });
        return Promise.resolve();
      },
    });
  });

  it('FR-PU08: answers unavailable while set so, and recovers', async () => {
    const validator = new InMemoryInvoiceValidator();
    const key = InvoiceKey.parse(buildKey());
    validator.register(key, {
      cnpj: Cnpj.create(STORE_CNPJ),
      issuedAt: new Date('2026-12-10T12:00:00.000Z'),
      total: Money.fromCents(100),
      buyerCpf: null,
    });

    validator.setAvailable(false);
    const down = await validator.lookup(key);
    validator.setAvailable(true);
    const up = await validator.lookup(key);

    expect(down).toEqual({ status: 'unavailable' });
    expect(up.status).toBe('found');
  });
});
