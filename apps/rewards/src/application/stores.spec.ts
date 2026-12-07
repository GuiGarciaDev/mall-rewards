import { store, world } from '../../test/fakes';
import { SyncStore } from './stores';

describe('SyncStore', () => {
  it('FR-RW04: keeps the newest copy of a store, whatever the order of its events', async () => {
    const { stores } = world();
    const sync = new SyncStore(stores);

    await expect(sync.execute(store({ revision: 2, name: 'Renamed' }))).resolves.toBe(true);
    await expect(sync.execute(store({ revision: 1 }))).resolves.toBe(false);
    await expect(sync.execute(store({ revision: 2, name: 'Again' }))).resolves.toBe(false);

    await expect(stores.findById(store().storeId)).resolves.toEqual(
      store({ revision: 2, name: 'Renamed' }),
    );
  });
});
