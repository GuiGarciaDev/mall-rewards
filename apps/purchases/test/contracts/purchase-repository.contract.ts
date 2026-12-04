import { outgoing, ValidatePurchase } from '@mall/contracts';
import type { PurchaseRepository } from '../../src/application/ports';
import { InvoiceKey } from '../../src/domain/invoice-key';
import { InvoiceReference } from '../../src/domain/invoice-reference';
import { Money } from '../../src/domain/money';
import { Purchase, PurchaseStatus } from '../../src/domain/purchase';
import { RejectionReason, ReviewReason } from '../../src/domain/validation-policy';
import { buildKey } from '../invoice-keys';

export interface PurchaseRepositoryHarness {
  repository: () => PurchaseRepository;
  /** The ValidatePurchase commands and follow-ups the committed changes sent, in order. */
  sent: () => Promise<{ purchaseId: string; route: string }[]>;
}

const SUBMITTED_AT = new Date('2026-12-10T15:00:00.000Z');
const ANA = '00000000-0000-4000-8000-0000000000c1';
const BRUNO = '00000000-0000-4000-8000-0000000000c2';
const LIMIT = { day: '2026-12-10', limit: 3 };
const idOf = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const keyOf = (n: number) => InvoiceKey.parse(buildKey({ number: String(n).padStart(9, '0') }));

function purchase(n: number, customerId = ANA, at = SUBMITTED_AT): Purchase {
  return Purchase.submit({
    id: idOf(n),
    customerId,
    reference: InvoiceReference.restore(
      keyOf(n),
      n % 2 === 0 ? { year: 2026, month: 12, day: 9 } : null,
    ),
    now: new Date(at.getTime() + n * 1_000),
  });
}

const validate = (p: Purchase) => [outgoing(ValidatePurchase, { purchaseId: p.id })];

/** Run against the in-memory repository and the Postgres one, so the fake cannot drift. */
export function purchaseRepositoryContract(
  name: string,
  harness: () => Promise<PurchaseRepositoryHarness>,
) {
  describe(`${name} (purchase repository contract)`, () => {
    let subject: PurchaseRepositoryHarness;
    let repository: PurchaseRepository;

    beforeEach(async () => {
      subject = await harness();
      repository = subject.repository();
    });

    it('FR-PU03: stores a submission with its events and finds it by id and by key', async () => {
      const submitted = purchase(2);

      await expect(repository.submit(submitted, validate(submitted), LIMIT)).resolves.toBe(
        'created',
      );

      await expect(repository.findById(submitted.id)).resolves.toEqual(submitted);
      await expect(repository.findByKey(keyOf(2))).resolves.toEqual(submitted);
      await expect(repository.findById(idOf(99))).resolves.toBeNull();
      await expect(subject.sent()).resolves.toEqual([
        { purchaseId: submitted.id, route: 'ValidatePurchase' },
      ]);
    });

    it('NFR-PU03: a second submission of the key writes nothing', async () => {
      await repository.submit(purchase(1), [], LIMIT);
      const copy = Purchase.restore({ ...purchase(1, BRUNO).toProps(), id: idOf(50) });

      await expect(repository.submit(copy, validate(copy), LIMIT)).resolves.toBe('duplicate');

      await expect(repository.findById(idOf(50))).resolves.toBeNull();
      await expect(subject.sent()).resolves.toEqual([]);
    });

    it('FR-PU12: takes one slot per submission, per customer and day, up to the limit', async () => {
      for (const n of [1, 2, 3]) {
        await expect(repository.submit(purchase(n), [], LIMIT)).resolves.toBe('created');
      }

      await expect(repository.submit(purchase(4), validate(purchase(4)), LIMIT)).resolves.toBe(
        'limit-reached',
      );
      await expect(repository.findById(idOf(4))).resolves.toBeNull();
      await expect(subject.sent()).resolves.toEqual([]);
      await expect(repository.submit(purchase(5, BRUNO), [], LIMIT)).resolves.toBe('created');
      await expect(
        repository.submit(purchase(6), [], { ...LIMIT, day: '2026-12-11' }),
      ).resolves.toBe('created');
    });

    it('FR-PU12: at the limit, a key already stored is reported as the limit, like any other', async () => {
      for (const n of [1, 2, 3]) {
        await repository.submit(purchase(n), [], LIMIT);
      }
      const copy = Purchase.restore({ ...purchase(1).toProps(), id: idOf(50) });

      await expect(repository.submit(copy, [], LIMIT)).resolves.toBe('limit-reached');
    });

    it('FR-PU12: a duplicate gives its slot back', async () => {
      await repository.submit(purchase(1), [], LIMIT);
      const copy = Purchase.restore({ ...purchase(1, BRUNO).toProps(), id: idOf(50) });
      for (let attempt = 0; attempt < 5; attempt += 1) {
        await repository.submit(copy, [], LIMIT);
      }

      await expect(repository.submit(purchase(7, BRUNO), [], LIMIT)).resolves.toBe('created');
    });

    it('FR-PU09: a change stores the whole purchase, its events and its follow-up', async () => {
      await repository.submit(purchase(2), [], LIMIT);
      const reviewedAt = new Date('2026-12-11T10:00:00.000Z');

      const outcome = await repository.change(idOf(2), (current) => {
        current.applyValidation(
          {
            outcome: 'UNDER_REVIEW',
            reason: ReviewReason.STORE_NOT_REGISTERED,
            invoice: { amount: Money.fromCents(12_345), issuedAt: SUBMITTED_AT },
          },
          reviewedAt,
        );
        current.resolveReview({
          approved: true,
          reason: 'checked',
          reviewerId: BRUNO,
          now: reviewedAt,
          storeId: idOf(77),
        });
        return {
          result: current.status,
          events: validate(current),
          followUp: { kind: 'retry', afterMs: 1_000 },
        };
      });

      expect(outcome).toEqual({ status: 'changed', result: PurchaseStatus.APPROVED });
      await expect(repository.findById(idOf(2))).resolves.toMatchObject({
        status: PurchaseStatus.APPROVED,
        statusReason: 'checked',
        storeId: idOf(77),
        amount: Money.fromCents(12_345),
        issuedAt: SUBMITTED_AT,
        review: { reviewerId: BRUNO, reason: 'checked', reviewedAt },
        updatedAt: reviewedAt,
        reference: InvoiceReference.restore(keyOf(2), { year: 2026, month: 12, day: 9 }),
      });
      await expect(subject.sent()).resolves.toEqual([
        { purchaseId: idOf(2), route: 'ValidatePurchase' },
        { purchaseId: idOf(2), route: 'retry:1000' },
      ]);
    });

    it('FR-PU08: a dead-letter follow-up is sent with its reason', async () => {
      await repository.submit(purchase(1), [], LIMIT);

      await repository.change(idOf(1), () => ({
        result: null,
        followUp: { kind: 'dead-letter', reason: 'VALIDATION_WINDOW_EXPIRED' },
      }));

      await expect(subject.sent()).resolves.toEqual([
        { purchaseId: idOf(1), route: 'dead-letter:VALIDATION_WINDOW_EXPIRED' },
      ]);
    });

    it('NFR-G07: a change runs once per message', async () => {
      await repository.submit(purchase(1), [], LIMIT);
      const message = { consumer: 'purchases.validation', messageId: idOf(500) };
      const change = () =>
        repository.change(
          idOf(1),
          () => ({ result: 'done', events: validate(purchase(1)) }),
          message,
        );

      await expect(change()).resolves.toEqual({ status: 'changed', result: 'done' });
      await expect(change()).resolves.toEqual({ status: 'already-processed' });
      await expect(subject.sent()).resolves.toHaveLength(1);
    });

    it('an error thrown by the change writes nothing, not even the message claim', async () => {
      await repository.submit(purchase(1), [], LIMIT);
      const message = { consumer: 'purchases.validation', messageId: idOf(501) };

      await expect(
        repository.change(
          idOf(1),
          (current) => {
            current.resolveReview({
              approved: false,
              reason: 'x',
              reviewerId: BRUNO,
              now: SUBMITTED_AT,
            });
            return { result: null };
          },
          message,
        ),
      ).rejects.toThrow();
      await expect(
        repository.change(idOf(1), () => ({ result: 'second try' }), message),
      ).resolves.toEqual({ status: 'changed', result: 'second try' });
      await expect(repository.findById(idOf(1))).resolves.toMatchObject({
        status: PurchaseStatus.PENDING,
      });
    });

    it('a change of an unknown purchase reports it', async () => {
      await expect(repository.change(idOf(9), () => ({ result: null }))).resolves.toEqual({
        status: 'not-found',
      });
    });

    it("FR-PU10: lists a customer's purchases newest first, by status, a page at a time", async () => {
      for (const n of [1, 2, 3]) {
        await repository.submit(purchase(n), [], LIMIT);
      }
      await repository.submit(purchase(4, BRUNO), [], LIMIT);
      await repository.change(idOf(2), (current) => {
        current.applyValidation(
          { outcome: 'REJECTED', reason: RejectionReason.INVOICE_NOT_FOUND },
          SUBMITTED_AT,
        );
        return { result: null };
      });

      const first = await repository.listOfCustomer(ANA, { status: null, page: 1, pageSize: 2 });
      const second = await repository.listOfCustomer(ANA, { status: null, page: 2, pageSize: 2 });
      const rejected = await repository.listOfCustomer(ANA, {
        status: PurchaseStatus.REJECTED,
        page: 1,
        pageSize: 10,
      });

      expect(first.total).toBe(3);
      expect(first.items.map((item) => item.id)).toEqual([idOf(3), idOf(2)]);
      expect(second.items.map((item) => item.id)).toEqual([idOf(1)]);
      expect(rejected).toEqual({ items: [await repository.findById(idOf(2))], total: 1 });
    });

    it('FR-PU09: lists the purchases in review, longest waiting first', async () => {
      for (const n of [1, 2, 3]) {
        await repository.submit(purchase(n), [], LIMIT);
      }
      for (const [n, minute] of [
        [3, 1],
        [1, 2],
      ] as const) {
        await repository.change(idOf(n), (current) => {
          current.applyValidation(
            { outcome: 'UNDER_REVIEW', reason: ReviewReason.ISSUER_MISMATCH, invoice: null },
            new Date(SUBMITTED_AT.getTime() + minute * 60_000),
          );
          return { result: null };
        });
      }

      const page = await repository.listUnderReview({ page: 1, pageSize: 10 });

      expect(page.total).toBe(2);
      expect(page.items.map((item) => item.id)).toEqual([idOf(3), idOf(1)]);
    });
  });
}
