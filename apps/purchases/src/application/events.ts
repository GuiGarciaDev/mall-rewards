import {
  type Outgoing,
  outgoing,
  PurchaseApproved,
  PurchaseRejected,
  StoreRegistered,
  StoreUpdated,
} from '@mall/contracts';
import type { Purchase } from '../domain/purchase';
import type { Store } from '../domain/store';

function storeSnapshot(store: Store) {
  return {
    storeId: store.id,
    name: store.name,
    cnpj: store.cnpj.value,
    category: store.category,
    active: store.active,
    revision: store.revision,
    occurredAt: store.updatedAt.toISOString(),
  };
}

/** FR-PU02 */
export function storeRegistered(store: Store): Outgoing {
  return outgoing(StoreRegistered, storeSnapshot(store));
}

/** FR-PU02 */
export function storeUpdated(store: Store): Outgoing {
  return outgoing(StoreUpdated, storeSnapshot(store));
}

/** FR-PU14. Called right after the approval, which set the store and the amount. */
export function purchaseApproved(purchase: Purchase, store: Store): Outgoing {
  return outgoing(PurchaseApproved, {
    purchaseId: purchase.id,
    customerId: purchase.customerId,
    storeId: store.id,
    category: store.category,
    amountCents: purchase.amount?.cents ?? 0,
    approvedAt: purchase.updatedAt.toISOString(),
  });
}

/** FR-PU14 */
export function purchaseRejected(purchase: Purchase): Outgoing {
  return outgoing(PurchaseRejected, {
    purchaseId: purchase.id,
    customerId: purchase.customerId,
    reason: purchase.statusReason ?? 'REJECTED',
    rejectedAt: purchase.updatedAt.toISOString(),
  });
}
