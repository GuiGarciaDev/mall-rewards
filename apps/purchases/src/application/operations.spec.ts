import { FakeDeadLetters, InMemoryCustomerDirectory } from '../../test/fakes';
import { RecordCustomer, ReprocessValidationDeadLetters } from './operations';

describe('operations', () => {
  it('FR-ID12: keeps the first copy of a registered customer', async () => {
    const customers = new InMemoryCustomerDirectory();
    const record = new RecordCustomer(customers);

    await record.execute({ id: 'customer-1', cpf: '52998224725' });
    await record.execute({ id: 'customer-1', cpf: null });

    await expect(customers.find('customer-1')).resolves.toEqual({
      id: 'customer-1',
      cpf: '52998224725',
    });
  });

  it('FR-PU15: counts the dead letters and moves at most the limit back', async () => {
    const deadLetters = new FakeDeadLetters();
    deadLetters.waiting = 3;
    const reprocess = new ReprocessValidationDeadLetters(deadLetters);

    await expect(reprocess.count()).resolves.toBe(3);
    await expect(reprocess.reprocess(2)).resolves.toBe(2);
    await expect(reprocess.count()).resolves.toBe(1);
  });
});
