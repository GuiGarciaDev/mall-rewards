import { buildKey } from '../../test/invoice-keys';
import { InvalidStatusTransitionError, ReviewReasonRequiredError } from './errors';
import { InvoiceKey } from './invoice-key';
import { InvoiceReference } from './invoice-reference';
import { Money } from './money';
import { canTransition, Purchase, type PurchaseProps, PurchaseStatus } from './purchase';
import {
  DelayReason,
  RejectionReason,
  ReviewReason,
  type ValidationDecision,
} from './validation-policy';

const SUBMITTED_AT = new Date('2026-12-10T15:00:00.000Z');
const LATER = new Date('2026-12-10T15:05:00.000Z');
const ISSUED_AT = new Date('2026-12-09T12:00:00.000Z');
const reference = InvoiceReference.fromKey(InvoiceKey.parse(buildKey()));

const DECISIONS: Record<Exclude<PurchaseStatus, 'PENDING'>, ValidationDecision> = {
  APPROVED: {
    outcome: 'APPROVED',
    storeId: 'store-1',
    amount: Money.fromCents(4_250),
    issuedAt: ISSUED_AT,
  },
  REJECTED: { outcome: 'REJECTED', reason: RejectionReason.CPF_MISMATCH },
  UNDER_REVIEW: { outcome: 'UNDER_REVIEW', reason: ReviewReason.STORE_NOT_REGISTERED },
  VALIDATION_DELAYED: { outcome: 'VALIDATION_DELAYED', reason: DelayReason.SEFAZ_UNAVAILABLE },
};

const ALLOWED: [PurchaseStatus, PurchaseStatus][] = [
  [PurchaseStatus.PENDING, PurchaseStatus.APPROVED],
  [PurchaseStatus.PENDING, PurchaseStatus.REJECTED],
  [PurchaseStatus.PENDING, PurchaseStatus.UNDER_REVIEW],
  [PurchaseStatus.PENDING, PurchaseStatus.VALIDATION_DELAYED],
  [PurchaseStatus.VALIDATION_DELAYED, PurchaseStatus.APPROVED],
  [PurchaseStatus.VALIDATION_DELAYED, PurchaseStatus.REJECTED],
  [PurchaseStatus.VALIDATION_DELAYED, PurchaseStatus.UNDER_REVIEW],
  [PurchaseStatus.VALIDATION_DELAYED, PurchaseStatus.VALIDATION_DELAYED],
  [PurchaseStatus.UNDER_REVIEW, PurchaseStatus.APPROVED],
  [PurchaseStatus.UNDER_REVIEW, PurchaseStatus.REJECTED],
];

const STATUSES = Object.values(PurchaseStatus);
const ALL_PAIRS = STATUSES.flatMap((from) => STATUSES.map((to) => [from, to] as const));
const isAllowed = (from: PurchaseStatus, to: PurchaseStatus) =>
  ALLOWED.some(([allowedFrom, allowedTo]) => allowedFrom === from && allowedTo === to);
const DENIED = ALL_PAIRS.filter(([from, to]) => !isAllowed(from, to));

function purchaseIn(status: PurchaseStatus, overrides: Partial<PurchaseProps> = {}): Purchase {
  return Purchase.restore({
    ...Purchase.submit({
      id: 'purchase-1',
      customerId: 'customer-1',
      reference,
      now: SUBMITTED_AT,
    }).toProps(),
    status,
    ...overrides,
  });
}

describe('Purchase', () => {
  it('FR-PU03: a submitted purchase starts PENDING with nothing decided yet', () => {
    const purchase = Purchase.submit({
      id: 'purchase-1',
      customerId: 'customer-1',
      reference,
      now: SUBMITTED_AT,
    });

    expect(purchase.toProps()).toEqual({
      id: 'purchase-1',
      customerId: 'customer-1',
      reference,
      status: PurchaseStatus.PENDING,
      statusReason: null,
      storeId: null,
      amount: null,
      issuedAt: null,
      review: null,
      submittedAt: SUBMITTED_AT,
      updatedAt: SUBMITTED_AT,
    });
    expect(purchase.id).toBe('purchase-1');
    expect(purchase.customerId).toBe('customer-1');
    expect(purchase.reference).toBe(reference);
    expect(purchase.submittedAt).toBe(SUBMITTED_AT);
  });

  describe('transition matrix', () => {
    it('FR-PU13: lists 25 pairs, 10 allowed and 15 denied', () => {
      expect(ALL_PAIRS).toHaveLength(25);
      expect(ALLOWED).toHaveLength(10);
      expect(DENIED).toHaveLength(15);
    });

    it.each(ALLOWED)('FR-PU13: allows %s → %s', (from, to) => {
      expect(canTransition(from, to)).toBe(true);
    });

    it.each(DENIED)('FR-PU13: denies %s → %s', (from, to) => {
      expect(canTransition(from, to)).toBe(false);
    });

    it.each(ALLOWED)('FR-PU13: a validation moves a purchase from %s to %s', (from, to) => {
      const purchase = purchaseIn(from);

      purchase.applyValidation(DECISIONS[to as Exclude<PurchaseStatus, 'PENDING'>], LATER);

      expect(purchase.status).toBe(to);
      expect(purchase.updatedAt).toBe(LATER);
    });

    it.each(DENIED.filter(([, to]) => to !== PurchaseStatus.PENDING))(
      'FR-PU13: a validation cannot move a purchase from %s to %s, and leaves it unchanged',
      (from, to) => {
        const purchase = purchaseIn(from);
        const before = purchase.toProps();

        expect(() => {
          purchase.applyValidation(DECISIONS[to as Exclude<PurchaseStatus, 'PENDING'>], LATER);
        }).toThrow(new InvalidStatusTransitionError(from, to));
        expect(purchase.toProps()).toEqual(before);
      },
    );
  });

  it('FR-PU05: an approval records the store, the amount and the issue date', () => {
    const purchase = purchaseIn(PurchaseStatus.VALIDATION_DELAYED, {
      statusReason: DelayReason.SEFAZ_UNAVAILABLE,
    });

    purchase.applyValidation(DECISIONS.APPROVED, LATER);

    expect(purchase.status).toBe(PurchaseStatus.APPROVED);
    expect(purchase.statusReason).toBeNull();
    expect(purchase.storeId).toBe('store-1');
    expect(purchase.amount).toEqual(Money.fromCents(4_250));
    expect(purchase.issuedAt).toBe(ISSUED_AT);
  });

  it.each([
    ['REJECTED', RejectionReason.CPF_MISMATCH],
    ['UNDER_REVIEW', ReviewReason.STORE_NOT_REGISTERED],
    ['VALIDATION_DELAYED', DelayReason.SEFAZ_UNAVAILABLE],
  ] as const)('FR-PU06: moving to %s records the reason', (status, reason) => {
    const purchase = purchaseIn(PurchaseStatus.PENDING);

    purchase.applyValidation(DECISIONS[status], LATER);

    expect(purchase.status).toBe(status);
    expect(purchase.statusReason).toBe(reason);
    expect(purchase.storeId).toBeNull();
    expect(purchase.amount).toBeNull();
    expect(purchase.issuedAt).toBeNull();
  });

  describe('review', () => {
    it.each([
      [true, PurchaseStatus.APPROVED],
      [false, PurchaseStatus.REJECTED],
    ])(
      'FR-PU09 FR-PU13: a review with approved=%s moves UNDER_REVIEW to %s',
      (approved, status) => {
        const purchase = purchaseIn(PurchaseStatus.UNDER_REVIEW);

        purchase.resolveReview({
          approved,
          reason: '  Store confirmed  ',
          reviewerId: 'admin-1',
          now: LATER,
        });

        expect(purchase.status).toBe(status);
        expect(purchase.statusReason).toBe('Store confirmed');
        expect(purchase.review).toEqual({
          reviewerId: 'admin-1',
          reason: 'Store confirmed',
          reviewedAt: LATER,
        });
        expect(purchase.updatedAt).toBe(LATER);
      },
    );

    it.each([
      [PurchaseStatus.PENDING, true, PurchaseStatus.APPROVED],
      [PurchaseStatus.VALIDATION_DELAYED, false, PurchaseStatus.REJECTED],
      [PurchaseStatus.APPROVED, false, PurchaseStatus.REJECTED],
      [PurchaseStatus.REJECTED, true, PurchaseStatus.APPROVED],
    ])('FR-PU13: a review of a purchase in %s is refused', (from, approved, to) => {
      const purchase = purchaseIn(from);

      expect(() => {
        purchase.resolveReview({ approved, reason: 'reason', reviewerId: 'admin-1', now: LATER });
      }).toThrow(new InvalidStatusTransitionError(from, to));
      expect(purchase.status).toBe(from);
      expect(purchase.review).toBeNull();
    });

    it.each(['', '   '])('FR-PU09: a review needs a reason ("%s" is refused)', (reason) => {
      const purchase = purchaseIn(PurchaseStatus.UNDER_REVIEW);

      expect(() => {
        purchase.resolveReview({ approved: true, reason, reviewerId: 'admin-1', now: LATER });
      }).toThrow(ReviewReasonRequiredError);
      expect(purchase.status).toBe(PurchaseStatus.UNDER_REVIEW);
    });
  });
});
