import type { Clock } from '@mall/kernel';
import { type Purchase, PurchaseStatus } from '../domain/purchase';
import type { Store } from '../domain/store';
import {
  ReviewReason,
  type ValidationDecision,
  type ValidationPolicy,
} from '../domain/validation-policy';
import { CustomerNotKnownYetError } from './errors';
import { purchaseApproved, purchaseRejected } from './events';
import type {
  CustomerDirectory,
  InvoiceValidatorPort,
  ProcessedMessage,
  PurchaseChange,
  PurchaseRepository,
  StoreRepository,
} from './ports';

export interface ValidationSettings {
  /** How long a delayed validation waits before SEFAZ is asked again (FR-PU08, NFR-PU06). */
  retryIntervalMs: number;
}

/** The status the purchase moved to, or `UNCHANGED` for a message with nothing left to do. */
export type ValidationResult = PurchaseStatus | 'UNCHANGED';

const UNCHANGED: PurchaseChange<ValidationResult> = { result: 'UNCHANGED' };

/**
 * FR-PU04 to FR-PU08b and FR-PU15: the validation worker. SEFAZ is asked outside the transaction;
 * the decision is then applied to the purchase as it is at that moment, once per message.
 */
export class ValidateSubmission {
  constructor(
    private readonly purchases: PurchaseRepository,
    private readonly stores: StoreRepository,
    private readonly customers: CustomerDirectory,
    private readonly validator: InvoiceValidatorPort,
    private readonly policy: ValidationPolicy,
    private readonly settings: ValidationSettings,
    private readonly clock: Clock,
  ) {}

  async execute(input: {
    purchaseId: string;
    message: ProcessedMessage;
  }): Promise<ValidationResult> {
    const purchase = await this.purchases.findById(input.purchaseId);
    if (purchase === null || !(purchase.awaitsValidation || purchase.awaitsRevalidation)) {
      return 'UNCHANGED';
    }
    const customer = await this.customers.find(purchase.customerId);
    if (customer === null) {
      throw new CustomerNotKnownYetError(purchase.customerId);
    }
    const key = purchase.reference.key;
    const [lookup, store] = await Promise.all([
      this.validator.lookup(key),
      this.stores.findByCnpj(key.issuerCnpj),
    ]);
    const now = this.clock.now();
    const decision = this.policy.decide({
      reference: purchase.reference,
      customerCpf: customer.cpf,
      submittedAt: purchase.submittedAt,
      lookup,
      store: store === null ? null : { id: store.id, active: store.active },
      now,
    });

    const outcome = await this.purchases.change(
      purchase.id,
      (current) => this.apply(current, decision, store, now),
      input.message,
    );
    return outcome.status === 'changed' ? outcome.result : 'UNCHANGED';
  }

  private apply(
    purchase: Purchase,
    decision: ValidationDecision,
    store: Store | null,
    now: Date,
  ): PurchaseChange<ValidationResult> {
    if (purchase.awaitsRevalidation) {
      return this.revalidate(purchase, decision, store, now);
    }
    if (!purchase.awaitsValidation) {
      return UNCHANGED;
    }
    purchase.applyValidation(decision, now);
    switch (decision.outcome) {
      case 'APPROVED':
      case 'REJECTED':
        return decided(purchase, store);
      case 'VALIDATION_DELAYED':
        return {
          result: purchase.status,
          followUp: { kind: 'retry', afterMs: this.settings.retryIntervalMs },
        };
      case 'UNDER_REVIEW':
        return isExpiredWindow(decision)
          ? { result: purchase.status, followUp: { kind: 'dead-letter', reason: decision.reason } }
          : { result: purchase.status };
    }
  }

  /**
   * FR-PU15. A purchase whose window expired leaves review only for a final answer. SEFAZ still
   * away (past the window, the policy calls it an expired window) sends the message back to the
   * DLQ; an answer that needs a reviewer leaves it to the reviewer, who already has it queued.
   */
  private revalidate(
    purchase: Purchase,
    decision: ValidationDecision,
    store: Store | null,
    now: Date,
  ): PurchaseChange<ValidationResult> {
    if (decision.outcome === 'APPROVED' || decision.outcome === 'REJECTED') {
      purchase.applyValidation(decision, now);
      return decided(purchase, store);
    }
    if (decision.outcome === 'VALIDATION_DELAYED' || isExpiredWindow(decision)) {
      return {
        result: 'UNCHANGED',
        followUp: { kind: 'dead-letter', reason: ReviewReason.VALIDATION_WINDOW_EXPIRED },
      };
    }
    return UNCHANGED;
  }
}

function decided(purchase: Purchase, store: Store | null): PurchaseChange<ValidationResult> {
  const event =
    store !== null && purchase.status === PurchaseStatus.APPROVED
      ? purchaseApproved(purchase, store)
      : purchaseRejected(purchase);
  return { result: purchase.status, events: [event] };
}

function isExpiredWindow(decision: ValidationDecision): boolean {
  return (
    decision.outcome === 'UNDER_REVIEW' &&
    decision.reason === ReviewReason.VALIDATION_WINDOW_EXPIRED
  );
}
