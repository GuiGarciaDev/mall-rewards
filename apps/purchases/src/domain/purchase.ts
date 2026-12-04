import {
  InvalidStatusTransitionError,
  ReviewApprovalIncompleteError,
  ReviewReasonRequiredError,
} from './errors';
import type { InvoiceReference } from './invoice-reference';
import type { Money } from './money';
import { ReviewReason, type ValidationDecision } from './validation-policy';

export enum PurchaseStatus {
  PENDING = 'PENDING',
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED',
  UNDER_REVIEW = 'UNDER_REVIEW',
  VALIDATION_DELAYED = 'VALIDATION_DELAYED',
}

const TRANSITIONS: Readonly<Record<PurchaseStatus, ReadonlySet<PurchaseStatus>>> = {
  [PurchaseStatus.PENDING]: new Set([
    PurchaseStatus.APPROVED,
    PurchaseStatus.REJECTED,
    PurchaseStatus.UNDER_REVIEW,
    PurchaseStatus.VALIDATION_DELAYED,
  ]),
  [PurchaseStatus.VALIDATION_DELAYED]: new Set([
    PurchaseStatus.APPROVED,
    PurchaseStatus.REJECTED,
    PurchaseStatus.UNDER_REVIEW,
    PurchaseStatus.VALIDATION_DELAYED,
  ]),
  [PurchaseStatus.UNDER_REVIEW]: new Set([PurchaseStatus.APPROVED, PurchaseStatus.REJECTED]),
  [PurchaseStatus.APPROVED]: new Set(),
  [PurchaseStatus.REJECTED]: new Set(),
};

export function canTransition(from: PurchaseStatus, to: PurchaseStatus): boolean {
  return TRANSITIONS[from].has(to);
}

export interface Review {
  reviewerId: string;
  reason: string;
  reviewedAt: Date;
}

export interface PurchaseProps {
  id: string;
  customerId: string;
  reference: InvoiceReference;
  status: PurchaseStatus;
  /** The rejection, review or delay reason of the current status. */
  statusReason: string | null;
  storeId: string | null;
  amount: Money | null;
  issuedAt: Date | null;
  review: Review | null;
  submittedAt: Date;
  updatedAt: Date;
}

export class Purchase {
  private constructor(private props: PurchaseProps) {}

  static submit(input: {
    id: string;
    customerId: string;
    reference: InvoiceReference;
    now: Date;
  }): Purchase {
    return new Purchase({
      id: input.id,
      customerId: input.customerId,
      reference: input.reference,
      status: PurchaseStatus.PENDING,
      statusReason: null,
      storeId: null,
      amount: null,
      issuedAt: null,
      review: null,
      submittedAt: input.now,
      updatedAt: input.now,
    });
  }

  static restore(props: PurchaseProps): Purchase {
    return new Purchase({ ...props });
  }

  get id(): string {
    return this.props.id;
  }

  get customerId(): string {
    return this.props.customerId;
  }

  get reference(): InvoiceReference {
    return this.props.reference;
  }

  get status(): PurchaseStatus {
    return this.props.status;
  }

  get statusReason(): string | null {
    return this.props.statusReason;
  }

  get storeId(): string | null {
    return this.props.storeId;
  }

  get amount(): Money | null {
    return this.props.amount;
  }

  get issuedAt(): Date | null {
    return this.props.issuedAt;
  }

  get review(): Review | null {
    return this.props.review;
  }

  get submittedAt(): Date {
    return this.props.submittedAt;
  }

  get updatedAt(): Date {
    return this.props.updatedAt;
  }

  /** Still waiting for SEFAZ: the validation worker decides it. */
  get awaitsValidation(): boolean {
    return (
      this.props.status === PurchaseStatus.PENDING ||
      this.props.status === PurchaseStatus.VALIDATION_DELAYED
    );
  }

  /**
   * FR-PU15: sent to review only because SEFAZ stayed away for the whole window, and not reviewed
   * yet. Reprocessing its message from the DLQ asks SEFAZ again.
   */
  get awaitsRevalidation(): boolean {
    return (
      this.props.status === PurchaseStatus.UNDER_REVIEW &&
      this.props.statusReason === ReviewReason.VALIDATION_WINDOW_EXPIRED &&
      this.props.review === null
    );
  }

  applyValidation(decision: ValidationDecision, now: Date): void {
    const target = PurchaseStatus[decision.outcome];
    this.assertCanMoveTo(target);
    if (decision.outcome === 'APPROVED') {
      this.props = {
        ...this.props,
        status: target,
        statusReason: null,
        storeId: decision.storeId,
        amount: decision.amount,
        issuedAt: decision.issuedAt,
        updatedAt: now,
      };
      return;
    }
    const invoice = decision.outcome === 'UNDER_REVIEW' ? decision.invoice : null;
    this.props = {
      ...this.props,
      status: target,
      statusReason: decision.reason,
      amount: invoice?.amount ?? this.props.amount,
      issuedAt: invoice?.issuedAt ?? this.props.issuedAt,
      updatedAt: now,
    };
  }

  /**
   * FR-PU09. An approval needs the store and the amount: the store is the one the reviewer found
   * for the CNPJ of the key, and the amount is the one SEFAZ reported, when it reported one, or
   * else the one the reviewer read on the invoice.
   */
  resolveReview(input: {
    approved: boolean;
    reason: string;
    reviewerId: string;
    now: Date;
    storeId?: string | null;
    amount?: Money | null;
  }): void {
    if (this.props.status !== PurchaseStatus.UNDER_REVIEW) {
      throw new InvalidStatusTransitionError(
        this.props.status,
        input.approved ? PurchaseStatus.APPROVED : PurchaseStatus.REJECTED,
      );
    }
    const reason = input.reason.trim();
    if (reason === '') {
      throw new ReviewReasonRequiredError();
    }
    const storeId = input.storeId ?? null;
    const amount = this.props.amount ?? input.amount ?? null;
    if (input.approved && (storeId === null || amount === null)) {
      throw new ReviewApprovalIncompleteError();
    }
    this.props = {
      ...this.props,
      ...(input.approved ? { storeId, amount } : {}),
      status: input.approved ? PurchaseStatus.APPROVED : PurchaseStatus.REJECTED,
      statusReason: reason,
      review: { reviewerId: input.reviewerId, reason, reviewedAt: input.now },
      updatedAt: input.now,
    };
  }

  toProps(): PurchaseProps {
    return { ...this.props };
  }

  private assertCanMoveTo(target: PurchaseStatus): void {
    if (!canTransition(this.props.status, target)) {
      throw new InvalidStatusTransitionError(this.props.status, target);
    }
  }
}
