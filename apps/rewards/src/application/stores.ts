import type { StoreCopy } from '../domain/store';
import type { StoreDirectory } from './ports';

/** FR-RW04: idempotent by revision, so its consumer needs no inbox. */
export class SyncStore {
  constructor(private readonly stores: StoreDirectory) {}

  execute(store: StoreCopy): Promise<boolean> {
    return this.stores.apply(store);
  }
}
