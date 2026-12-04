import { buildKey, STORE_CNPJ } from './invoice-keys';
import { Cnpj } from '../src/domain/cnpj';
import { InvoiceKey } from '../src/domain/invoice-key';
import { Money } from '../src/domain/money';
import { InMemoryInvoiceValidator } from '../src/infra/memory/in-memory-invoice.validator';
import { invoiceValidatorContract } from './contracts/invoice-validator.contract';
import { purchaseRepositoryContract } from './contracts/purchase-repository.contract';
import { storeRepositoryContract } from './contracts/store-repository.contract';
import {
  InMemoryCustomerDirectory,
  InMemoryPurchaseRepository,
  InMemoryStoreRepository,
} from './fakes';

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

purchaseRepositoryContract('InMemoryPurchaseRepository', () => {
  const repository = new InMemoryPurchaseRepository();
  return Promise.resolve({
    repository: () => repository,
    sent: () =>
      Promise.resolve(
        repository.sent.map((sent) => {
          if ('type' in sent) {
            return {
              purchaseId: (sent.payload as { purchaseId: string }).purchaseId,
              route: sent.type,
            };
          }
          return {
            purchaseId: sent.purchaseId,
            route:
              sent.kind === 'retry'
                ? `retry:${String(sent.afterMs)}`
                : `dead-letter:${sent.reason}`,
          };
        }),
      ),
  });
});

storeRepositoryContract('in-memory stores', () => {
  const stores = new InMemoryStoreRepository();
  const customers = new InMemoryCustomerDirectory();
  return Promise.resolve({
    stores: () => stores,
    customers: () => customers,
    sent: () => Promise.resolve(stores.events.map((event) => event.contract.type)),
  });
});
