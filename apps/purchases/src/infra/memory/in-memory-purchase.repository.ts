import type { Outgoing } from '@mall/contracts';
import type {
  ChangeOutcome,
  DailyLimit,
  Page,
  PageRequest,
  ProcessedMessage,
  PurchaseChange,
  PurchaseRepository,
  SubmissionOutcome,
  ValidationFollowUp,
} from '../../application/ports';
import type { InvoiceKey } from '../../domain/invoice-key';
import { Purchase, PurchaseStatus } from '../../domain/purchase';
import { pageOf } from './in-memory-stores';

/** What a committed change sent: an integration event, or the next step of a validation. */
export type Sent =
  { kind: 'event'; type: string; payload: unknown } | ({ purchaseId: string } & ValidationFollowUp);

/** For the unit tests; it shares the contract suite of the Postgres one. */
export class InMemoryPurchaseRepository implements PurchaseRepository {
  private readonly purchases = new Map<string, Purchase>();
  private readonly slots = new Map<string, number>();
  private readonly processed = new Set<string>();
  readonly sent: Sent[] = [];

  submit(
    purchase: Purchase,
    events: readonly Outgoing[],
    limit: DailyLimit,
  ): Promise<SubmissionOutcome> {
    // In the order of the database: the slot is claimed first, and a duplicate gives it back.
    const slot = `${purchase.customerId}|${limit.day}`;
    const used = this.slots.get(slot) ?? 0;
    if (used >= limit.limit) {
      return Promise.resolve('limit-reached');
    }
    if (this.findStoredByKey(purchase.reference.key) !== undefined) {
      return Promise.resolve('duplicate');
    }
    this.slots.set(slot, used + 1);
    this.purchases.set(purchase.id, copyOf(purchase));
    this.record(events);
    return Promise.resolve('created');
  }

  findById(id: string): Promise<Purchase | null> {
    const stored = this.purchases.get(id);
    return Promise.resolve(stored === undefined ? null : copyOf(stored));
  }

  findByKey(key: InvoiceKey): Promise<Purchase | null> {
    const stored = this.findStoredByKey(key);
    return Promise.resolve(stored === undefined ? null : copyOf(stored));
  }

  change<T>(
    id: string,
    apply: (purchase: Purchase) => PurchaseChange<T>,
    processed?: ProcessedMessage,
  ): Promise<ChangeOutcome<T>> {
    // Run as a promise, so an error thrown by `apply` rejects it as the database adapter's does.
    return Promise.resolve().then(() => this.changeNow(id, apply, processed));
  }

  private changeNow<T>(
    id: string,
    apply: (purchase: Purchase) => PurchaseChange<T>,
    processed?: ProcessedMessage,
  ): ChangeOutcome<T> {
    const inbox = processed === undefined ? null : `${processed.consumer}|${processed.messageId}`;
    if (inbox !== null && this.processed.has(inbox)) {
      return { status: 'already-processed' };
    }
    const stored = this.purchases.get(id);
    if (stored === undefined) {
      return { status: 'not-found' };
    }
    const working = copyOf(stored);
    const change = apply(working);
    if (inbox !== null) {
      this.processed.add(inbox);
    }
    this.purchases.set(id, working);
    this.record(change.events ?? []);
    if (change.followUp !== undefined) {
      this.sent.push({ purchaseId: id, ...change.followUp });
    }
    return { status: 'changed', result: change.result };
  }

  listOfCustomer(
    customerId: string,
    filter: PageRequest & { status: PurchaseStatus | null },
  ): Promise<Page<Purchase>> {
    const matching = [...this.purchases.values()]
      .filter(
        (purchase) =>
          purchase.customerId === customerId &&
          (filter.status === null || purchase.status === filter.status),
      )
      .sort(
        (a, b) =>
          b.submittedAt.getTime() - a.submittedAt.getTime() || b.id.localeCompare(a.id, 'en'),
      );
    return Promise.resolve(pageOf(matching.map(copyOf), filter));
  }

  listUnderReview(page: PageRequest): Promise<Page<Purchase>> {
    const matching = [...this.purchases.values()]
      .filter((purchase) => purchase.status === PurchaseStatus.UNDER_REVIEW)
      .sort(
        (a, b) => a.updatedAt.getTime() - b.updatedAt.getTime() || a.id.localeCompare(b.id, 'en'),
      );
    return Promise.resolve(pageOf(matching.map(copyOf), page));
  }

  private findStoredByKey(key: InvoiceKey): Purchase | undefined {
    return [...this.purchases.values()].find(
      (purchase) => purchase.reference.key.value === key.value,
    );
  }

  private record(events: readonly Outgoing[]): void {
    for (const event of events) {
      this.sent.push({ kind: 'event', type: event.contract.type, payload: event.payload });
    }
  }
}

function copyOf(purchase: Purchase): Purchase {
  return Purchase.restore(purchase.toProps());
}
