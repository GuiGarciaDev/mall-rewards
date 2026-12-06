import { buildKey } from '../../test/invoice-keys';
import {
  InvalidStatusTransitionError,
  ReviewApprovalIncompleteError,
  ReviewReasonRequiredError,
} from './errors';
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
const aReference = () => InvoiceReference.fromKey(InvoiceKey.parse(buildKey()));

const DECISIONS: Record<Exclude<PurchaseStatus, 'PENDING'>, ValidationDecision> = {
  APPROVED: {
    outcome: 'APPROVED',
    storeId: 'store-1',
    amount: Money.fromCents(4_250),
    issuedAt: ISSUED_AT,
  },
  REJECTED: { outcome: 'REJECTED', reason: RejectionReason.CPF_MISMATCH },
  UNDER_REVIEW: {
    outcome: 'UNDER_REVIEW',
    reason: ReviewReason.VALIDATION_WINDOW_EXPIRED,
    invoice: null,
  },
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
      reference: aReference(),
      now: SUBMITTED_AT,
    }).toProps(),
    status,
    ...overrides,
  });
}

describe('Purchase', () => {
  it('FR-PU03: a submitted purchase starts PENDING with nothing decided yet', () => {
    const reference = aReference();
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
    ['UNDER_REVIEW', ReviewReason.VALIDATION_WINDOW_EXPIRED],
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

  it('FR-PU07: a review keeps the amount and issue time SEFAZ reported', () => {
    const purchase = purchaseIn(PurchaseStatus.PENDING);

    purchase.applyValidation(
      {
        outcome: 'UNDER_REVIEW',
        reason: ReviewReason.STORE_NOT_REGISTERED,
        invoice: { amount: Money.fromCents(9_900), issuedAt: ISSUED_AT },
      },
      LATER,
    );

    expect(purchase.toProps()).toMatchObject({
      status: PurchaseStatus.UNDER_REVIEW,
      statusReason: ReviewReason.STORE_NOT_REGISTERED,
      storeId: null,
      amount: Money.fromCents(9_900),
      issuedAt: ISSUED_AT,
      updatedAt: LATER,
    });
  });

  describe('what the validation worker may decide', () => {
    it.each([
      [PurchaseStatus.PENDING, true],
      [PurchaseStatus.VALIDATION_DELAYED, true],
      [PurchaseStatus.UNDER_REVIEW, false],
      [PurchaseStatus.APPROVED, false],
      [PurchaseStatus.REJECTED, false],
    ])('FR-PU04: a purchase in %s awaits validation: %s', (status, expected) => {
      expect(purchaseIn(status).awaitsValidation).toBe(expected);
    });

    it('FR-PU15: only a review caused by the expired window, not yet decided, awaits revalidation', () => {
      const expired = { statusReason: ReviewReason.VALIDATION_WINDOW_EXPIRED };
      const review = { reviewerId: 'admin-1', reason: 'checked', reviewedAt: LATER };

      expect(purchaseIn(PurchaseStatus.UNDER_REVIEW, expired).awaitsRevalidation).toBe(true);
      expect(
        purchaseIn(PurchaseStatus.UNDER_REVIEW, { ...expired, review }).awaitsRevalidation,
      ).toBe(false);
      expect(
        purchaseIn(PurchaseStatus.UNDER_REVIEW, {
          statusReason: ReviewReason.STORE_NOT_REGISTERED,
        }).awaitsRevalidation,
      ).toBe(false);
      expect(purchaseIn(PurchaseStatus.REJECTED, expired).awaitsRevalidation).toBe(false);
    });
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
          storeId: 'store-1',
          amount: Money.fromCents(1_000),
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

    it('FR-PU09: an approval records the store and the amount the reviewer gave', () => {
      const purchase = purchaseIn(PurchaseStatus.UNDER_REVIEW);

      purchase.resolveReview({
        approved: true,
        reason: 'Invoice checked by hand',
        reviewerId: 'admin-1',
        now: LATER,
        storeId: 'store-1',
        amount: Money.fromCents(1_000),
      });

      expect(purchase.storeId).toBe('store-1');
      expect(purchase.amount).toEqual(Money.fromCents(1_000));
    });

    it('FR-PU09: the amount SEFAZ reported wins over the one the reviewer gave', () => {
      const purchase = purchaseIn(PurchaseStatus.UNDER_REVIEW, { amount: Money.fromCents(9_900) });

      purchase.resolveReview({
        approved: true,
        reason: 'Store registered now',
        reviewerId: 'admin-1',
        now: LATER,
        storeId: 'store-1',
        amount: Money.fromCents(1),
      });

      expect(purchase.amount).toEqual(Money.fromCents(9_900));
    });

    it.each([
      ['no store', () => ({ storeId: null, amount: Money.fromCents(1_000) })],
      ['no amount', () => ({ storeId: 'store-1', amount: null })],
      ['neither', () => ({})],
    ])('FR-PU09: an approval with %s is refused', (_case, build) => {
      const missing = build();
      const purchase = purchaseIn(PurchaseStatus.UNDER_REVIEW);

      expect(() => {
        purchase.resolveReview({
          approved: true,
          reason: 'ok',
          reviewerId: 'admin-1',
          now: LATER,
          ...missing,
        });
      }).toThrow(ReviewApprovalIncompleteError);
      expect(purchase.status).toBe(PurchaseStatus.UNDER_REVIEW);
      expect(purchase.review).toBeNull();
    });

    it('FR-PU09: a rejection needs neither store nor amount and keeps them empty', () => {
      const purchase = purchaseIn(PurchaseStatus.UNDER_REVIEW);

      purchase.resolveReview({
        approved: false,
        reason: 'Not ours',
        reviewerId: 'admin-1',
        now: LATER,
        storeId: 'store-1',
      });

      expect(purchase.status).toBe(PurchaseStatus.REJECTED);
      expect(purchase.storeId).toBeNull();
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
