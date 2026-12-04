import { FixedClock } from '@mall/testing';
import { InMemoryPurchaseRepository, InMemoryStoreRepository } from '../../test/fakes';
import { buildKey, STORE_CNPJ } from '../../test/invoice-keys';
import { Cnpj } from '../domain/cnpj';
import { InvalidStatusTransitionError, ReviewApprovalIncompleteError } from '../domain/errors';
import { InvoiceKey } from '../domain/invoice-key';
import { InvoiceReference } from '../domain/invoice-reference';
import { Money } from '../domain/money';
import { Purchase, PurchaseStatus } from '../domain/purchase';
import { Store } from '../domain/store';
import { ReviewReason } from '../domain/validation-policy';
import { PurchaseNotFoundError } from './errors';
import { ListReviewQueue, ResolveReview } from './review';

const SUBMITTED_AT = new Date('2026-12-10T15:00:00.000Z');
const REVIEWED_AT = new Date('2026-12-11T09:00:00.000Z');
const CUSTOMER_ID = '00000000-0000-4000-8000-0000000000c1';
const ADMIN_ID = '00000000-0000-4000-8000-0000000000e1';
const STORE_ID = '00000000-0000-4000-8000-0000000000d1';
const keyNumber = (n: number) => InvoiceKey.parse(buildKey({ number: String(n).padStart(9, '0') }));
const idOf = (n: number) => `00000000-0000-4000-8000-0000000000a${String(n)}`;

function setup() {
  const purchases = new InMemoryPurchaseRepository();
  const stores = new InMemoryStoreRepository();
  const review = new ResolveReview(purchases, stores, new FixedClock(REVIEWED_AT));

  async function inReview(n: number, reason: ReviewReason, amount: Money | null = null) {
    await purchases.submit(
      Purchase.submit({
        id: idOf(n),
        customerId: CUSTOMER_ID,
        reference: InvoiceReference.fromKey(keyNumber(n)),
        now: SUBMITTED_AT,
      }),
      [],
      { day: '2026-12-10', limit: 10 },
    );
    await purchases.change(idOf(n), (purchase) => {
      purchase.applyValidation(
        {
          outcome: 'UNDER_REVIEW',
          reason,
          invoice: amount === null ? null : { amount, issuedAt: SUBMITTED_AT },
        },
        new Date(SUBMITTED_AT.getTime() + n * 1_000),
      );
      return { result: null };
    });
  }

  async function registerStore() {
    await stores.add(
      Store.register({
        id: STORE_ID,
        name: 'Demo Store',
        cnpj: Cnpj.create(STORE_CNPJ),
        category: 'BOOKS',
        now: SUBMITTED_AT,
      }),
      [],
    );
  }

  return { purchases, stores, review, inReview, registerStore };
}

const decision = (overrides: Partial<Parameters<ResolveReview['execute']>[0]> = {}) => ({
  purchaseId: idOf(1),
  reviewerId: ADMIN_ID,
  approved: true,
  reason: 'Store registered after the purchase',
  amountCents: null,
  ...overrides,
});

describe('review', () => {
  it('FR-PU09: lists the purchases in review, oldest first, a page at a time', async () => {
    const { purchases, inReview } = setup();
    await inReview(1, ReviewReason.STORE_NOT_REGISTERED);
    await inReview(2, ReviewReason.VALIDATION_WINDOW_EXPIRED);
    await inReview(3, ReviewReason.ISSUER_MISMATCH);

    const page = await new ListReviewQueue(purchases).execute({ page: 1, pageSize: 2 });

    expect(page.total).toBe(3);
    expect(page.items.map((purchase) => purchase.id)).toEqual([idOf(1), idOf(2)]);
  });

  it('FR-PU09 FR-PU14: an approval records who and when and publishes PurchaseApproved', async () => {
    const { purchases, inReview, registerStore, review } = setup();
    await inReview(1, ReviewReason.STORE_NOT_REGISTERED, Money.fromCents(4_200));
    await registerStore();

    const purchase = await review.execute(decision());

    expect(purchase.toProps()).toMatchObject({
      status: PurchaseStatus.APPROVED,
      storeId: STORE_ID,
      amount: Money.fromCents(4_200),
      review: {
        reviewerId: ADMIN_ID,
        reason: 'Store registered after the purchase',
        reviewedAt: REVIEWED_AT,
      },
    });
    expect(await purchases.findById(idOf(1))).toEqual(purchase);
    expect(purchases.sent).toEqual([
      {
        kind: 'event',
        type: 'PurchaseApproved',
        payload: {
          purchaseId: idOf(1),
          customerId: CUSTOMER_ID,
          storeId: STORE_ID,
          category: 'BOOKS',
          amountCents: 4_200,
          approvedAt: REVIEWED_AT.toISOString(),
        },
      },
    ]);
  });

  it('FR-PU09: without an amount from SEFAZ, the approval takes the one the reviewer read', async () => {
    const { inReview, registerStore, review } = setup();
    await inReview(1, ReviewReason.VALIDATION_WINDOW_EXPIRED);
    await registerStore();

    const purchase = await review.execute(decision({ amountCents: 1_999 }));

    expect(purchase.amount).toEqual(Money.fromCents(1_999));
  });

  it('FR-PU09: an approval without a registered store or an amount is refused', async () => {
    const { purchases, inReview, registerStore, review } = setup();
    await inReview(1, ReviewReason.STORE_NOT_REGISTERED, Money.fromCents(4_200));
    await inReview(2, ReviewReason.VALIDATION_WINDOW_EXPIRED);

    await expect(review.execute(decision())).rejects.toThrow(ReviewApprovalIncompleteError);
    await registerStore();
    await expect(review.execute(decision({ purchaseId: idOf(2) }))).rejects.toThrow(
      ReviewApprovalIncompleteError,
    );
    expect(purchases.sent).toEqual([]);
    expect((await purchases.listUnderReview({ page: 1, pageSize: 10 })).total).toBe(2);
  });

  it('FR-PU09 FR-PU14: a rejection publishes PurchaseRejected with the reviewer reason', async () => {
    const { purchases, inReview, review } = setup();
    await inReview(1, ReviewReason.ISSUER_MISMATCH);

    await review.execute(decision({ approved: false, reason: 'Invoice of another mall' }));

    expect(purchases.sent).toEqual([
      {
        kind: 'event',
        type: 'PurchaseRejected',
        payload: {
          purchaseId: idOf(1),
          customerId: CUSTOMER_ID,
          reason: 'Invoice of another mall',
          rejectedAt: REVIEWED_AT.toISOString(),
        },
      },
    ]);
  });

  it('FR-PU09 FR-PU13: a purchase already decided cannot be reviewed again', async () => {
    const { purchases, inReview, review } = setup();
    await inReview(1, ReviewReason.ISSUER_MISMATCH);
    await review.execute(decision({ approved: false }));

    await expect(review.execute(decision({ approved: false }))).rejects.toThrow(
      InvalidStatusTransitionError,
    );
    expect(purchases.sent).toHaveLength(1);
  });

  it('FR-PU09: an unknown purchase is not found', async () => {
    const { review } = setup();

    await expect(review.execute(decision())).rejects.toThrow(PurchaseNotFoundError);
  });
});
