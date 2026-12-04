import type { Outgoing } from '@mall/contracts';
import {
  StoreAlreadyRegisteredError,
  StoreChangedConcurrentlyError,
} from '../../application/errors';
import type {
  Customer,
  CustomerDirectory,
  Page,
  PageRequest,
  StoreRepository,
} from '../../application/ports';
import type { Cnpj } from '../../domain/cnpj';
import { Store } from '../../domain/store';

/** For the unit tests; it shares the contract suite of the Postgres one. */
export class InMemoryStoreRepository implements StoreRepository {
  private readonly stores = new Map<string, Store>();
  readonly events: Outgoing[] = [];

  add(store: Store, events: readonly Outgoing[]): Promise<void> {
    if ([...this.stores.values()].some((stored) => stored.cnpj.equals(store.cnpj))) {
      return Promise.reject(new StoreAlreadyRegisteredError());
    }
    this.stores.set(store.id, Store.restore(store.toProps()));
    this.events.push(...events);
    return Promise.resolve();
  }

  save(store: Store, events: readonly Outgoing[]): Promise<void> {
    const stored = this.stores.get(store.id);
    if (stored?.revision !== store.revision - 1) {
      return Promise.reject(new StoreChangedConcurrentlyError());
    }
    this.stores.set(store.id, Store.restore(store.toProps()));
    this.events.push(...events);
    return Promise.resolve();
  }

  findById(id: string): Promise<Store | null> {
    return Promise.resolve(copyOf(this.stores.get(id)));
  }

  findByCnpj(cnpj: Cnpj): Promise<Store | null> {
    return Promise.resolve(
      copyOf([...this.stores.values()].find((store) => store.cnpj.equals(cnpj))),
    );
  }

  list(page: PageRequest): Promise<Page<Store>> {
    const sorted = [...this.stores.values()].sort(
      (a, b) => a.name.localeCompare(b.name, 'en') || a.id.localeCompare(b.id, 'en'),
    );
    return Promise.resolve(
      pageOf(
        sorted.map((store) => Store.restore(store.toProps())),
        page,
      ),
    );
  }
}

export class InMemoryCustomerDirectory implements CustomerDirectory {
  private readonly customers = new Map<string, Customer>();

  find(customerId: string): Promise<Customer | null> {
    const customer = this.customers.get(customerId);
    return Promise.resolve(customer === undefined ? null : { ...customer });
  }

  register(customer: Customer): Promise<void> {
    if (!this.customers.has(customer.id)) {
      this.customers.set(customer.id, { ...customer });
    }
    return Promise.resolve();
  }
}

export function pageOf<T>(items: readonly T[], page: PageRequest): Page<T> {
  const start = (page.page - 1) * page.pageSize;
  return { items: items.slice(start, start + page.pageSize), total: items.length };
}

function copyOf(store: Store | undefined): Store | null {
  return store === undefined ? null : Store.restore(store.toProps());
}
