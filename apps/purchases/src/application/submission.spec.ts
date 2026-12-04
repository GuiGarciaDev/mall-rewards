import { FixedClock, SequentialIdGenerator } from '@mall/testing';
import { InMemoryPurchaseRepository } from '../../test/fakes';
import { buildKey } from '../../test/invoice-keys';
import { InvalidInvoiceKeyError } from '../domain/errors';
import { PurchaseStatus } from '../domain/purchase';
import {
  DailySubmissionLimitError,
  InvoiceOfAnotherCustomerError,
  PurchaseNotFoundError,
} from './errors';
import type { InvoiceKey } from '../domain/invoice-key';
import type { Purchase } from '../domain/purchase';
import type { SubmissionOutcome } from './ports';
import { GetCustomerPurchase, ListCustomerPurchases, SubmitPurchase } from './submission';

const NOW = new Date('2026-12-10T15:00:00.000Z');
const ANA = '0b6f3a52-1c1e-4d55-9d0b-2b1f7c2a9e01';
const BRUNO = '0b6f3a52-1c1e-4d55-9d0b-2b1f7c2a9e02';
const keyNumber = (n: number) => buildKey({ number: String(n).padStart(9, '0') });

function setup() {
  const purchases = new InMemoryPurchaseRepository();
  const clock = new FixedClock(NOW);
  const submit = new SubmitPurchase(purchases, new SequentialIdGenerator(), clock);
  return { purchases, clock, submit };
}

describe('SubmitPurchase', () => {
  it('FR-PU03 FR-PU04: stores a PENDING purchase and asks the worker to validate it', async () => {
    const { purchases, submit } = setup();

    const result = await submit.execute({ customerId: ANA, invoice: keyNumber(1) });

    expect(result.created).toBe(true);
    expect(result.purchase.toProps()).toMatchObject({
      id: '00000000-0000-4000-8000-000000000001',
      customerId: ANA,
      status: PurchaseStatus.PENDING,
      submittedAt: NOW,
    });
    expect(await purchases.findById(result.purchase.id)).toEqual(result.purchase);
    expect(purchases.sent).toEqual([
      { kind: 'event', type: 'ValidatePurchase', payload: { purchaseId: result.purchase.id } },
    ]);
  });

  it('FR-PU03: refuses an invalid key without storing anything', async () => {
    const { purchases, submit } = setup();
    const key = keyNumber(1);
    const wrongCheckDigit = `${key.slice(0, 43)}${String((Number(key[43]) + 1) % 10)}`;

    await expect(submit.execute({ customerId: ANA, invoice: wrongCheckDigit })).rejects.toThrow(
      InvalidInvoiceKeyError,
    );
    expect(purchases.sent).toEqual([]);
  });

  it('FR-PU11: the same key from the same customer returns the existing purchase', async () => {
    const { purchases, submit, clock } = setup();
    const first = await submit.execute({ customerId: ANA, invoice: keyNumber(1) });
    clock.advanceBy(60_000);

    const again = await submit.execute({ customerId: ANA, invoice: ` ${keyNumber(1)} ` });

    expect(again.created).toBe(false);
    expect(again.purchase).toEqual(first.purchase);
    expect(purchases.sent).toHaveLength(1);
  });

  it('FR-PU11: the same key from another customer is a conflict', async () => {
    const { purchases, submit } = setup();
    await submit.execute({ customerId: ANA, invoice: keyNumber(1) });

    await expect(submit.execute({ customerId: BRUNO, invoice: keyNumber(1) })).rejects.toThrow(
      InvoiceOfAnotherCustomerError,
    );
    expect(purchases.sent).toHaveLength(1);
  });

  it('FR-PU11: losing a race for the key answers as a resubmission would', async () => {
    const { purchases, submit } = setup();
    const winner = await submit.execute({ customerId: ANA, invoice: keyNumber(1) });
    const late = (repository: InMemoryPurchaseRepository) =>
      new SubmitPurchase(repository, new SequentialIdGenerator(), new FixedClock(NOW));

    await expect(
      late(new RacingRepository(purchases)).execute({ customerId: BRUNO, invoice: keyNumber(1) }),
    ).rejects.toThrow(InvoiceOfAnotherCustomerError);
    await expect(
      late(new RacingRepository(purchases)).execute({ customerId: ANA, invoice: keyNumber(1) }),
    ).resolves.toEqual({ created: false, purchase: winner.purchase });
  });

  it('FR-PU12: the 11th invoice of the day is refused until midnight in Brasília', async () => {
    const { purchases, submit } = setup();
    for (let n = 1; n <= 10; n += 1) {
      await submit.execute({ customerId: ANA, invoice: keyNumber(n) });
    }

    const refused = submit.execute({ customerId: ANA, invoice: keyNumber(11) });

    await expect(refused).rejects.toThrow(DailySubmissionLimitError);
    await expect(refused).rejects.toMatchObject({
      limit: 10,
      // From 12:00 to 24:00 in Brasília.
      retryAfterMs: 12 * 60 * 60 * 1000,
    });
    expect(purchases.sent).toHaveLength(10);
    await expect(
      submit.execute({ customerId: BRUNO, invoice: keyNumber(11) }),
    ).resolves.toMatchObject({ created: true });
  });

  it('FR-PU12 FR-PU11: at the limit, a resubmission still answers with the purchase', async () => {
    const { submit } = setup();
    for (let n = 1; n <= 10; n += 1) {
      await submit.execute({ customerId: ANA, invoice: keyNumber(n) });
    }

    await expect(submit.execute({ customerId: ANA, invoice: keyNumber(3) })).resolves.toMatchObject(
      { created: false },
    );
  });

  it('FR-PU12: the limit starts again on the next day in Brasília', async () => {
    const { submit, clock } = setup();
    for (let n = 1; n <= 10; n += 1) {
      await submit.execute({ customerId: ANA, invoice: keyNumber(n) });
    }

    clock.set(new Date('2026-12-11T03:00:00.000Z'));

    await expect(
      submit.execute({ customerId: ANA, invoice: keyNumber(11) }),
    ).resolves.toMatchObject({ created: true });
  });
});

/**
 * The race of NFR-PU03: the key was not stored when this submission looked, but another one stored
 * it first, so the database reports a duplicate.
 */
class RacingRepository extends InMemoryPurchaseRepository {
  private raced = false;

  constructor(private readonly winner: InMemoryPurchaseRepository) {
    super();
  }

  override findByKey(key: InvoiceKey): Promise<Purchase | null> {
    return this.raced ? this.winner.findByKey(key) : Promise.resolve(null);
  }

  override submit(): Promise<SubmissionOutcome> {
    this.raced = true;
    return Promise.resolve('duplicate');
  }
}

describe('customer purchases', () => {
  async function seeded() {
    const { purchases, submit, clock } = setup();
    for (let n = 1; n <= 3; n += 1) {
      await submit.execute({ customerId: ANA, invoice: keyNumber(n) });
      clock.advanceBy(1_000);
    }
    await submit.execute({ customerId: BRUNO, invoice: keyNumber(4) });
    return purchases;
  }

  it("FR-PU10: lists only the customer's own purchases, newest first, a page at a time", async () => {
    const list = new ListCustomerPurchases(await seeded());

    const first = await list.execute({ customerId: ANA, status: null, page: 1, pageSize: 2 });
    const second = await list.execute({ customerId: ANA, status: null, page: 2, pageSize: 2 });

    expect(first.total).toBe(3);
    expect(first.items.map((purchase) => purchase.reference.key.value)).toEqual([
      keyNumber(3),
      keyNumber(2),
    ]);
    expect(second.items.map((purchase) => purchase.reference.key.value)).toEqual([keyNumber(1)]);
  });

  it('FR-PU10: filters by status', async () => {
    const list = new ListCustomerPurchases(await seeded());

    await expect(
      list.execute({ customerId: ANA, status: PurchaseStatus.APPROVED, page: 1, pageSize: 10 }),
    ).resolves.toEqual({ items: [], total: 0 });
    await expect(
      list.execute({ customerId: ANA, status: PurchaseStatus.PENDING, page: 1, pageSize: 10 }),
    ).resolves.toMatchObject({ total: 3 });
  });

  it("FR-PU10: shows the customer's purchase and hides another customer's as missing", async () => {
    const purchases = await seeded();
    const get = new GetCustomerPurchase(purchases);
    const own = await purchases.findById('00000000-0000-4000-8000-000000000001');

    await expect(
      get.execute({ customerId: ANA, purchaseId: '00000000-0000-4000-8000-000000000001' }),
    ).resolves.toEqual(own);
    await expect(
      get.execute({ customerId: BRUNO, purchaseId: '00000000-0000-4000-8000-000000000001' }),
    ).rejects.toThrow(PurchaseNotFoundError);
    await expect(
      get.execute({ customerId: ANA, purchaseId: '00000000-0000-4000-8000-0000000000ff' }),
    ).rejects.toThrow(PurchaseNotFoundError);
  });
});
