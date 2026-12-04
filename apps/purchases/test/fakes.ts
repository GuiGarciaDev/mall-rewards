import type { ValidationDeadLetters } from '../src/application/ports';

export { InMemoryInvoiceValidator } from '../src/infra/memory/in-memory-invoice.validator';
export {
  InMemoryPurchaseRepository,
  type Sent,
} from '../src/infra/memory/in-memory-purchase.repository';
export {
  InMemoryCustomerDirectory,
  InMemoryStoreRepository,
} from '../src/infra/memory/in-memory-stores';

export class FakeDeadLetters implements ValidationDeadLetters {
  waiting = 0;

  count(): Promise<number> {
    return Promise.resolve(this.waiting);
  }

  reprocess(limit: number): Promise<number> {
    const moved = Math.min(limit, this.waiting);
    this.waiting -= moved;
    return Promise.resolve(moved);
  }
}
