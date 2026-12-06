/**
 * FR-RW04: the local copy of a store of Purchases, as its last `StoreRegistered` or `StoreUpdated`
 * left it. The copy with the highest revision wins, so an event that arrives late or twice never
 * brings an older state back.
 */
export interface StoreCopy {
  storeId: string;
  name: string;
  category: string;
  active: boolean;
  revision: number;
}

export function isNewerThan(candidate: StoreCopy, current: StoreCopy | null): boolean {
  return current === null || candidate.revision > current.revision;
}
