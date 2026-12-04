import type { CustomerDirectory, StoreRepository } from '../../src/application/ports';
import {
  StoreAlreadyRegisteredError,
  StoreChangedConcurrentlyError,
} from '../../src/application/errors';
import { storeRegistered, storeUpdated } from '../../src/application/events';
import { Cnpj } from '../../src/domain/cnpj';
import { Store } from '../../src/domain/store';
import { OTHER_CNPJ, STORE_CNPJ } from '../invoice-keys';

export interface StoreRepositoryHarness {
  stores: () => StoreRepository;
  customers: () => CustomerDirectory;
  /** The types of the events the committed changes stored, in order. */
  sent: () => Promise<string[]>;
}

const NOW = new Date('2026-12-10T15:00:00.000Z');
const LATER = new Date('2026-12-10T16:00:00.000Z');
const idOf = (n: number) => `00000000-0000-4000-8000-0000000000d${String(n)}`;

function store(n: number, name: string, cnpj: string): Store {
  return Store.register({ id: idOf(n), name, cnpj: Cnpj.create(cnpj), category: 'FOOD', now: NOW });
}

/** Run against the in-memory adapters and the Postgres ones, so the fakes cannot drift. */
export function storeRepositoryContract(
  name: string,
  harness: () => Promise<StoreRepositoryHarness>,
) {
  describe(`${name} (store repository and customer directory contract)`, () => {
    let subject: StoreRepositoryHarness;
    let stores: StoreRepository;

    beforeEach(async () => {
      subject = await harness();
      stores = subject.stores();
    });

    it('FR-PU01 FR-PU02: stores a store with its event and finds it by id and CNPJ', async () => {
      const added = store(1, 'Demo Store', STORE_CNPJ);

      await stores.add(added, [storeRegistered(added)]);

      await expect(stores.findById(idOf(1))).resolves.toEqual(added);
      await expect(stores.findByCnpj(Cnpj.create(STORE_CNPJ))).resolves.toEqual(added);
      await expect(stores.findByCnpj(Cnpj.create(OTHER_CNPJ))).resolves.toBeNull();
      await expect(stores.findById(idOf(9))).resolves.toBeNull();
      await expect(subject.sent()).resolves.toEqual(['StoreRegistered']);
    });

    it('FR-PU01: refuses a second store with the CNPJ and writes nothing', async () => {
      await stores.add(store(1, 'Demo Store', STORE_CNPJ), []);
      const copy = store(2, 'Copy', STORE_CNPJ);

      await expect(stores.add(copy, [storeRegistered(copy)])).rejects.toThrow(
        StoreAlreadyRegisteredError,
      );
      await expect(stores.findById(idOf(2))).resolves.toBeNull();
      await expect(subject.sent()).resolves.toEqual([]);
    });

    it('FR-PU01 FR-PU02: saves an edit with its event', async () => {
      await stores.add(store(1, 'Demo Store', STORE_CNPJ), []);
      const edited = (await stores.findById(idOf(1))) as Store;
      edited.change({ name: 'Renamed', category: 'BOOKS', active: false }, LATER);

      await stores.save(edited, [storeUpdated(edited)]);

      await expect(stores.findById(idOf(1))).resolves.toEqual(edited);
      await expect(subject.sent()).resolves.toEqual(['StoreUpdated']);
    });

    it('FR-PU01: of two edits made from the same revision, the second is refused', async () => {
      await stores.add(store(1, 'Demo Store', STORE_CNPJ), []);
      const first = (await stores.findById(idOf(1))) as Store;
      const second = (await stores.findById(idOf(1))) as Store;
      first.change({ name: 'First' }, LATER);
      second.change({ name: 'Second' }, LATER);
      await stores.save(first, []);

      await expect(stores.save(second, [storeUpdated(second)])).rejects.toThrow(
        StoreChangedConcurrentlyError,
      );
      await expect(stores.findById(idOf(1))).resolves.toMatchObject({ name: 'First' });
      await expect(subject.sent()).resolves.toEqual([]);
    });

    it('FR-PU01: lists by name, then id, a page at a time', async () => {
      await stores.add(store(1, 'Zeta', STORE_CNPJ), []);
      await stores.add(store(2, 'Alpha', OTHER_CNPJ), []);

      const first = await stores.list({ page: 1, pageSize: 1 });
      const second = await stores.list({ page: 2, pageSize: 1 });

      expect(first.total).toBe(2);
      expect(first.items.map((item) => item.name)).toEqual(['Alpha']);
      expect(second.items.map((item) => item.name)).toEqual(['Zeta']);
    });

    it('FR-ID12: keeps the first copy of a customer', async () => {
      const customers = subject.customers();
      const id = idOf(5);

      await customers.register({ id, cpf: '52998224725' });
      await customers.register({ id, cpf: null });

      await expect(customers.find(id)).resolves.toEqual({ id, cpf: '52998224725' });
      await expect(customers.find(idOf(6))).resolves.toBeNull();
    });
  });
}
