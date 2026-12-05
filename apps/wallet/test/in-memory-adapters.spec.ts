import { balanceCacheContract } from './contracts/balance-cache.contract';
import { earningRuleRepositoryContract } from './contracts/earning-rule-repository.contract';
import { ledgerContract } from './contracts/ledger.contract';
import { InMemoryBalanceCache, InMemoryEarningRuleRepository, InMemoryLedger } from './fakes';

ledgerContract('InMemoryLedger', () => {
  const ledger = new InMemoryLedger();
  return Promise.resolve({
    ledger: () => ledger,
    sent: (customerId) =>
      Promise.resolve(
        ledger.events
          .filter((event) => (event.payload as { customerId?: string }).customerId === customerId)
          .map((event) => event.contract.type),
      ),
  });
});

earningRuleRepositoryContract('InMemoryEarningRuleRepository', () => {
  const rules = new InMemoryEarningRuleRepository();
  return Promise.resolve({ rules: () => rules });
});

balanceCacheContract('InMemoryBalanceCache', () => Promise.resolve(new InMemoryBalanceCache()));
