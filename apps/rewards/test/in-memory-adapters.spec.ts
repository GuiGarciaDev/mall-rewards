import { rewardsStoreContract } from './contracts/rewards-store.contract';
import { world } from './fakes';

rewardsStoreContract('in-memory adapters', () => {
  const w = world();
  return Promise.resolve({
    catalog: w.catalog,
    stores: w.stores,
    redemptions: w.redemptions,
    vouchers: w.vouchers,
    transactions: w.transactions,
    published: () => Promise.resolve(w.database.published.map((event) => event.contract.type)),
  });
});
