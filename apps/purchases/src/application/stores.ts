import type { Clock, IdGenerator } from '@mall/kernel';
import { Cnpj } from '../domain/cnpj';
import { Store, type StoreChanges } from '../domain/store';
import { StoreNotFoundError } from './errors';
import { storeRegistered, storeUpdated } from './events';
import type { Page, PageRequest, StoreRepository } from './ports';

/** FR-PU01, FR-PU02 */
export class RegisterStore {
  constructor(
    private readonly stores: StoreRepository,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  async execute(input: { name: string; cnpj: string; category: string }): Promise<Store> {
    const store = Store.register({
      id: this.ids.generate(),
      name: input.name,
      cnpj: Cnpj.create(input.cnpj),
      category: input.category,
      now: this.clock.now(),
    });
    await this.stores.add(store, [storeRegistered(store)]);
    return store;
  }
}

/** FR-PU01, FR-PU02: edits, deactivates and reactivates. */
export class UpdateStore {
  constructor(
    private readonly stores: StoreRepository,
    private readonly clock: Clock,
  ) {}

  async execute(input: { storeId: string; changes: StoreChanges }): Promise<Store> {
    const store = await this.stores.findById(input.storeId);
    if (store === null) {
      throw new StoreNotFoundError();
    }
    if (store.change(input.changes, this.clock.now())) {
      await this.stores.save(store, [storeUpdated(store)]);
    }
    return store;
  }
}

export class GetStore {
  constructor(private readonly stores: StoreRepository) {}

  async execute(input: { storeId: string }): Promise<Store> {
    const store = await this.stores.findById(input.storeId);
    if (store === null) {
      throw new StoreNotFoundError();
    }
    return store;
  }
}

export class ListStores {
  constructor(private readonly stores: StoreRepository) {}

  execute(page: PageRequest): Promise<Page<Store>> {
    return this.stores.list(page);
  }
}
