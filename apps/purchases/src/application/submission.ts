import { outgoing, ValidatePurchase } from '@mall/contracts';
import type { Clock, IdGenerator } from '@mall/kernel';
import { InvoiceReference } from '../domain/invoice-reference';
import { Purchase, type PurchaseStatus } from '../domain/purchase';
import {
  DAILY_SUBMISSION_LIMIT,
  nextSubmissionDayAt,
  submissionDayOf,
} from '../domain/submission-day';
import {
  DailySubmissionLimitError,
  InvoiceOfAnotherCustomerError,
  PurchaseNotFoundError,
} from './errors';
import type { Page, PageRequest, PurchaseRepository } from './ports';

export interface SubmissionResult {
  /** False for a resubmission of the customer's own invoice (FR-PU11). */
  created: boolean;
  purchase: Purchase;
}

/**
 * FR-PU03, FR-PU04, FR-PU11, FR-PU12. Only the key is checked here; SEFAZ is asked by the
 * validation worker, so a slow SEFAZ never slows the submission down (NFR-PU04).
 */
export class SubmitPurchase {
  constructor(
    private readonly purchases: PurchaseRepository,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  async execute(input: { customerId: string; invoice: string }): Promise<SubmissionResult> {
    const reference = InvoiceReference.parse(input.invoice);
    const existing = await this.purchases.findByKey(reference.key);
    if (existing !== null) {
      return resubmission(existing, input.customerId);
    }

    const now = this.clock.now();
    const purchase = Purchase.submit({
      id: this.ids.generate(),
      customerId: input.customerId,
      reference,
      now,
    });
    const outcome = await this.purchases.submit(
      purchase,
      [outgoing(ValidatePurchase, { purchaseId: purchase.id })],
      { day: submissionDayOf(now), limit: DAILY_SUBMISSION_LIMIT },
    );
    if (outcome === 'limit-reached') {
      throw new DailySubmissionLimitError(
        DAILY_SUBMISSION_LIMIT,
        nextSubmissionDayAt(now).getTime() - now.getTime(),
      );
    }
    if (outcome === 'duplicate') {
      // A simultaneous submission of the same key was stored first (NFR-PU03).
      const winner = await this.purchases.findByKey(reference.key);
      if (winner === null) {
        throw new Error('A duplicate key was reported, but no purchase has it.');
      }
      return resubmission(winner, input.customerId);
    }
    return { created: true, purchase };
  }
}

function resubmission(existing: Purchase, customerId: string): SubmissionResult {
  if (existing.customerId !== customerId) {
    throw new InvoiceOfAnotherCustomerError();
  }
  return { created: false, purchase: existing };
}

/** FR-PU10 */
export class ListCustomerPurchases {
  constructor(private readonly purchases: PurchaseRepository) {}

  execute(
    input: PageRequest & { customerId: string; status: PurchaseStatus | null },
  ): Promise<Page<Purchase>> {
    return this.purchases.listOfCustomer(input.customerId, input);
  }
}

/** FR-PU10: another customer's purchase is reported as missing, so its existence is not revealed. */
export class GetCustomerPurchase {
  constructor(private readonly purchases: PurchaseRepository) {}

  async execute(input: { customerId: string; purchaseId: string }): Promise<Purchase> {
    const purchase = await this.purchases.findById(input.purchaseId);
    if (purchase?.customerId !== input.customerId) {
      throw new PurchaseNotFoundError();
    }
    return purchase;
  }
}
