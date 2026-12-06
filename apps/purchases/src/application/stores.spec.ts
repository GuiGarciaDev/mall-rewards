import { FixedClock, SequentialIdGenerator } from '@mall/testing';
import { InMemoryStoreRepository } from '../../test/fakes';
import { OTHER_CNPJ, STORE_CNPJ } from '../../test/invoice-keys';
import { InvalidCnpjError, InvalidStoreCategoryError } from '../domain/errors';
import { StoreAlreadyRegisteredError, StoreNotFoundError } from './errors';
import { GetStore, ListStores, RegisterStore, UpdateStore } from './stores';

const NOW = new Date('2026-12-10T15:00:00.000Z');
const LATER = new Date('2026-12-10T16:00:00.000Z');
const STORE_ID = '00000000-0000-4000-8000-000000000001';

function setup() {
  const stores = new InMemoryStoreRepository();
  const clock = new FixedClock(NOW);
  return {
    stores,
    clock,
    register: new RegisterStore(stores, new SequentialIdGenerator(), clock),
    update: new UpdateStore(stores, clock),
  };
}

const snapshot = {
  storeId: STORE_ID,
  name: 'Demo Store',
  cnpj: STORE_CNPJ,
  category: 'FASHION',
  active: true,
  revision: 1,
  occurredAt: NOW.toISOString(),
};

describe('stores', () => {
  it('FR-PU01 FR-PU02: registers a store from a masked CNPJ and publishes StoreRegistered', async () => {
    const { stores, register } = setup();

    const store = await register.execute({
      name: 'Demo Store',
      cnpj: '11.222.333/0001-81',
      category: 'FASHION',
    });

    expect(store.id).toBe(STORE_ID);
    await expect(new GetStore(stores).execute({ storeId: STORE_ID })).resolves.toEqual(store);
    expect(stores.events.map((event) => [event.contract.type, event.payload])).toEqual([
      ['StoreRegistered', snapshot],
    ]);
  });

  it('FR-PU01: refuses a CNPJ already registered and an invalid one', async () => {
    const { stores, register } = setup();
    await register.execute({ name: 'Demo Store', cnpj: STORE_CNPJ, category: 'FASHION' });

    await expect(
      register.execute({ name: 'Copy', cnpj: STORE_CNPJ, category: 'FOOD' }),
    ).rejects.toThrow(StoreAlreadyRegisteredError);
    await expect(
      register.execute({ name: 'Bad', cnpj: '11222333000182', category: 'FOOD' }),
    ).rejects.toThrow(InvalidCnpjError);
    expect(stores.events).toHaveLength(1);
  });

  it('FR-PU01 FR-PU02: an edit publishes StoreUpdated with the whole store', async () => {
    const { stores, register, update, clock } = setup();
    await register.execute({ name: 'Demo Store', cnpj: STORE_CNPJ, category: 'FASHION' });
    clock.set(LATER);

    const store = await update.execute({
      storeId: STORE_ID,
      changes: { name: 'Renamed', active: false },
    });

    expect(store).toMatchObject({ name: 'Renamed', active: false, revision: 2 });
    expect(stores.events[1]?.payload).toEqual({
      ...snapshot,
      name: 'Renamed',
      active: false,
      revision: 2,
      occurredAt: LATER.toISOString(),
    });
  });

  it('FR-PU02: an edit that changes nothing publishes nothing', async () => {
    const { stores, register, update } = setup();
    await register.execute({ name: 'Demo Store', cnpj: STORE_CNPJ, category: 'FASHION' });

    await update.execute({ storeId: STORE_ID, changes: { category: 'FASHION' } });

    expect(stores.events).toHaveLength(1);
  });

  it('FR-PU01: an invalid edit or an unknown store changes nothing', async () => {
    const { stores, register, update } = setup();
    await register.execute({ name: 'Demo Store', cnpj: STORE_CNPJ, category: 'FASHION' });

    await expect(
      update.execute({ storeId: STORE_ID, changes: { category: 'PETS' } }),
    ).rejects.toThrow(InvalidStoreCategoryError);
    await expect(
      update.execute({ storeId: '00000000-0000-4000-8000-0000000000ff', changes: {} }),
    ).rejects.toThrow(StoreNotFoundError);
    await expect(
      new GetStore(stores).execute({ storeId: '00000000-0000-4000-8000-0000000000ff' }),
    ).rejects.toThrow(StoreNotFoundError);
    expect(stores.events).toHaveLength(1);
  });

  it('FR-PU01: lists the stores by name, a page at a time', async () => {
    const { stores, register } = setup();
    await register.execute({ name: 'Zeta', cnpj: STORE_CNPJ, category: 'FASHION' });
    await register.execute({ name: 'Alpha', cnpj: OTHER_CNPJ, category: 'FOOD' });

    const page = await new ListStores(stores).execute({ page: 1, pageSize: 1 });

    expect(page.total).toBe(2);
    expect(page.items.map((store) => store.name)).toEqual(['Alpha']);
  });
});
