import type { Clock } from '@mall/kernel';
import { Money } from '../domain/money';
import type { Purchase } from '../domain/purchase';
import { PurchaseNotFoundError } from './errors';
import { purchaseApproved, purchaseRejected } from './events';
import type { Page, PageRequest, PurchaseRepository, StoreRepository } from './ports';

/** FR-PU09 */
export class ListReviewQueue {
  constructor(private readonly purchases: PurchaseRepository) {}

  execute(page: PageRequest): Promise<Page<Purchase>> {
    return this.purchases.listUnderReview(page);
  }
}

/**
 * FR-PU09. The store of an approval is the one registered under the CNPJ of the key: to approve
 * the invoice of an unregistered store, the admin registers the store first.
 */
export class ResolveReview {
  constructor(
    private readonly purchases: PurchaseRepository,
    private readonly stores: StoreRepository,
    private readonly clock: Clock,
  ) {}

  async execute(input: {
    purchaseId: string;
    reviewerId: string;
    approved: boolean;
    reason: string;
    amountCents: number | null;
  }): Promise<Purchase> {
    const purchase = await this.purchases.findById(input.purchaseId);
    if (purchase === null) {
      throw new PurchaseNotFoundError();
    }
    const store = await this.stores.findByCnpj(purchase.reference.key.issuerCnpj);
    const amount = input.amountCents === null ? null : Money.fromCents(input.amountCents);
    const now = this.clock.now();

    const outcome = await this.purchases.change(purchase.id, (current) => {
      current.resolveReview({
        approved: input.approved,
        reason: input.reason,
        reviewerId: input.reviewerId,
        now,
        storeId: store?.id ?? null,
        amount,
      });
      const event =
        input.approved && store !== null
          ? purchaseApproved(current, store)
          : purchaseRejected(current);
      return { result: current, events: [event] };
    });
    if (outcome.status !== 'changed') {
      throw new PurchaseNotFoundError();
    }
    return outcome.result;
  }
}
