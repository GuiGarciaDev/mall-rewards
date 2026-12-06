import { DebitRequested, outgoing } from '@mall/contracts';
import { randomUUID } from 'node:crypto';
import { IdempotencyKeyTakenError, VoucherCodeTakenError } from '../../src/application/errors';
import type {
  Catalog,
  CatalogQuery,
  RedemptionRepository,
  StoreDirectory,
  Transactions,
  VoucherRepository,
} from '../../src/application/ports';
import { Redemption } from '../../src/domain/redemption';
import { LIMITS, type Reward } from '../../src/domain/reward';
import { Voucher } from '../../src/domain/voucher';
import { at, CUSTOMER, DAY, NOW, OTHER_CUSTOMER, reward, STORE, store } from '../fakes';

export interface RewardsHarness {
  catalog: Catalog;
  stores: StoreDirectory;
  redemptions: RedemptionRepository;
  vouchers: VoucherRepository;
  transactions: Transactions;
  /** The types of the events committed, in order. */
  published: () => Promise<string[]>;
}

const OTHER_STORE = '00000000-0000-4000-8000-00000000005b';

const query = (overrides: Partial<CatalogQuery> = {}): CatalogQuery => ({
  displayedAt: null,
  inStockOnly: false,
  types: [],
  storeId: null,
  fundedBy: null,
  maxPointsCost: null,
  excludeStoreIds: [],
  offset: 0,
  limit: 50,
  ...overrides,
});

function redemptionOf(rewardOf: Reward, customerId = CUSTOMER, key = randomUUID(), now = NOW) {
  return Redemption.request({
    id: randomUUID(),
    customerId,
    reward: rewardOf,
    idempotencyKey: key,
    now,
    timeoutMs: 60_000,
  });
}

let codes = 0;
function voucherOf(redemption: Redemption, now = NOW, code?: string) {
  codes += 1;
  return Voucher.issue({
    id: randomUUID(),
    code: code ?? `C${String(codes).padStart(11, '0')}`,
    redemption,
    now,
  });
}

/** The same suite runs against the in-memory adapters and the MongoDB ones (plan, rule 4). */
export function rewardsStoreContract(name: string, setup: () => Promise<RewardsHarness>): void {
  describe(`${name} (rewards store contract)`, () => {
    let h: RewardsHarness;

    beforeEach(async () => {
      h = await setup();
    });

    async function added(overrides: Parameters<typeof reward>[0] = {}): Promise<Reward> {
      const created = reward({ id: randomUUID(), ...overrides });
      await h.catalog.add(created);
      return created;
    }

    const stockOf = async (id: string) => (await h.catalog.findById(id))?.stock;

    describe('catalog', () => {
      it('FR-RW01 NFR-RW01: keeps every type with its own fields', async () => {
        await h.stores.apply(store());
        const parking = await added();
        const cinema = await added({
          details: { type: 'CINEMA', tickets: 3 },
          displayUntil: at(DAY),
        });
        const offer = await added({
          details: { type: 'STORE_DISCOUNT', storeId: STORE, percentOff: 25 },
          fundedBy: 'STORE',
        });

        for (const created of [parking, cinema, offer]) {
          await expect(h.catalog.findById(created.id)).resolves.toEqual(created);
        }
        await expect(h.catalog.findById(randomUUID())).resolves.toBeNull();
      });

      it('FR-RW01: a save changes every field but the stock', async () => {
        const parking = await added({ stock: 5 });
        await h.catalog.adjustStock(parking.id, -1, LIMITS.maxStock);
        parking.change({ title: 'Changed', details: { hours: 4 }, active: false }, at(1));

        await h.catalog.save(parking);

        expect((await h.catalog.findById(parking.id))?.toProps()).toEqual({
          ...parking.toProps(),
          stock: 4,
        });
      });

      it('NFR-RW03: a stock adjustment stays within zero and the maximum', async () => {
        const parking = await added({ stock: 2 });

        await expect(h.catalog.adjustStock(parking.id, -2, 10)).resolves.toMatchObject({
          stock: 0,
        });
        await expect(h.catalog.adjustStock(parking.id, -1, 10)).resolves.toBeNull();
        await expect(h.catalog.adjustStock(parking.id, 10, 10)).resolves.toMatchObject({
          stock: 10,
        });
        await expect(h.catalog.adjustStock(parking.id, 1, 10)).resolves.toBeNull();
        await expect(h.catalog.adjustStock(randomUUID(), 1, 10)).resolves.toBeNull();
        await expect(stockOf(parking.id)).resolves.toBe(10);
      });

      it('FR-RW03: lists by display period, stock, type, store, funder, cost and excluded stores', async () => {
        const now = at(0);
        const parking = await added({ pointsCost: 100 });
        const cinema = await added({ details: { type: 'CINEMA', tickets: 1 }, pointsCost: 200 });
        const offer = await added({
          details: { type: 'STORE_DISCOUNT', storeId: STORE, percentOff: 10 },
          fundedBy: 'STORE',
          pointsCost: 300,
        });
        const other = await added({
          details: { type: 'STORE_DISCOUNT', storeId: OTHER_STORE, percentOff: 10 },
          pointsCost: 400,
        });
        const empty = await added({ pointsCost: 500, stock: 0 });
        const starts = await added({ pointsCost: 600, displayFrom: now, now: at(-1) });
        const ended = await added({ pointsCost: 700, displayUntil: now });
        const ending = await added({ pointsCost: 800, displayUntil: at(1) });
        const future = await added({ pointsCost: 900, displayFrom: at(1), now: at(-1) });
        const inactive = await added({ pointsCost: 1_000 });
        inactive.change({ active: false }, now);
        await h.catalog.save(inactive);
        const ids = async (overrides: Partial<CatalogQuery>) =>
          (await h.catalog.list(query(overrides))).items.map((item) => item.id);

        await expect(ids({})).resolves.toEqual(
          [parking, cinema, offer, other, empty, starts, ended, ending, future, inactive].map(
            (item) => item.id,
          ),
        );
        await expect(ids({ displayedAt: now, inStockOnly: true })).resolves.toEqual(
          [parking, cinema, offer, other, starts, ending].map((item) => item.id),
        );
        await expect(ids({ displayedAt: now })).resolves.toContain(empty.id);
        await expect(ids({ types: ['CINEMA', 'STORE_DISCOUNT'] })).resolves.toEqual(
          [cinema, offer, other].map((item) => item.id),
        );
        await expect(ids({ storeId: STORE })).resolves.toEqual([offer.id]);
        await expect(ids({ fundedBy: 'STORE' })).resolves.toEqual([offer.id]);
        await expect(ids({ maxPointsCost: 200 })).resolves.toEqual([parking.id, cinema.id]);
        await expect(ids({ excludeStoreIds: [OTHER_STORE], maxPointsCost: 400 })).resolves.toEqual([
          parking.id,
          cinema.id,
          offer.id,
        ]);
        await expect(ids({ storeId: STORE, excludeStoreIds: [STORE] })).resolves.toEqual([]);
      });

      it('FR-RW03: pages cheapest first, by id among equals, with the total', async () => {
        const created = [];
        for (let index = 0; index < 5; index += 1) {
          created.push(await added({ pointsCost: 100 }));
        }
        const sorted = created.map((item) => item.id).sort();

        const page = await h.catalog.list(query({ offset: 1, limit: 3 }));

        expect(page.items.map((item) => item.id)).toEqual(sorted.slice(1, 4));
        expect(page.total).toBe(5);
      });
    });

    describe('stores', () => {
      it('FR-RW04: keeps the copy with the highest revision', async () => {
        await expect(h.stores.apply(store({ revision: 2, name: 'Second' }))).resolves.toBe(true);
        await expect(h.stores.apply(store({ revision: 1, name: 'First' }))).resolves.toBe(false);
        await expect(h.stores.apply(store({ revision: 2, name: 'Twice' }))).resolves.toBe(false);
        await expect(h.stores.findById(STORE)).resolves.toEqual(
          store({ revision: 2, name: 'Second' }),
        );
        await expect(h.stores.apply(store({ revision: 3, active: false }))).resolves.toBe(true);
        await expect(h.stores.findById(STORE)).resolves.toEqual(
          store({ revision: 3, active: false }),
        );
      });

      it('FR-RW04: finds stores by id and lists the inactive ones', async () => {
        await h.stores.apply(store());
        await h.stores.apply(store({ storeId: OTHER_STORE, active: false }));

        const found = await h.stores.findByIds([OTHER_STORE, STORE, randomUUID()]);
        expect(found.map((copy) => copy.storeId).sort()).toEqual([STORE, OTHER_STORE].sort());
        await expect(h.stores.inactiveIds()).resolves.toEqual([OTHER_STORE]);
        await expect(h.stores.findById(randomUUID())).resolves.toBeNull();
      });
    });

    describe('transactions', () => {
      it('NFR-G09: commits the writes and their events together', async () => {
        const parking = await added({ stock: 2 });
        const redemption = redemptionOf(parking);

        await h.transactions.run(async (transaction) => {
          expect(await transaction.claim({ consumer: 'test', messageId: randomUUID() })).toBe(true);
          expect(await transaction.takeStock(parking.id, NOW)).toBe(true);
          await transaction.addRedemption(redemption);
          await transaction.publish([
            outgoing(DebitRequested, {
              redemptionId: redemption.id,
              customerId: CUSTOMER,
              points: 300,
              requestedAt: NOW.toISOString(),
            }),
          ]);
        });

        await expect(stockOf(parking.id)).resolves.toBe(1);
        await expect(h.redemptions.findById(redemption.id)).resolves.toEqual(redemption);
        await expect(h.published()).resolves.toEqual(['DebitRequested']);
      });

      it('NFR-G09: a transaction that throws keeps none of its writes, events or claims', async () => {
        const parking = await added({ stock: 2 });
        const redemption = redemptionOf(parking);
        const message = { consumer: 'test', messageId: randomUUID() };

        await expect(
          h.transactions.run(async (transaction) => {
            await transaction.claim(message);
            await transaction.takeStock(parking.id, NOW);
            await transaction.addRedemption(redemption);
            await transaction.publish([
              outgoing(DebitRequested, {
                redemptionId: redemption.id,
                customerId: CUSTOMER,
                points: 1,
                requestedAt: NOW.toISOString(),
              }),
            ]);
            throw new Error('rolled back');
          }),
        ).rejects.toThrow('rolled back');

        await expect(stockOf(parking.id)).resolves.toBe(2);
        await expect(h.redemptions.findById(redemption.id)).resolves.toBeNull();
        await expect(h.published()).resolves.toEqual([]);
        await expect(h.transactions.run((transaction) => transaction.claim(message))).resolves.toBe(
          true,
        );
      });

      it('NFR-G07: a message is claimed once', async () => {
        const message = { consumer: 'test', messageId: randomUUID() };
        await expect(h.transactions.run((t) => t.claim(message))).resolves.toBe(true);
        await expect(h.transactions.run((t) => t.claim(message))).resolves.toBe(false);
        await expect(
          h.transactions.run((t) => t.claim({ ...message, consumer: 'another' })),
        ).resolves.toBe(true);
      });

      it('NFR-RW03: takes a unit only while the reward is displayed and has one', async () => {
        const one = await added({ stock: 1 });
        const ending = await added({ displayUntil: at(1) });
        const inactive = await added();
        inactive.change({ active: false }, NOW);
        await h.catalog.save(inactive);
        const take = (id: string, now = NOW) => h.transactions.run((t) => t.takeStock(id, now));

        await expect(take(one.id)).resolves.toBe(true);
        await expect(take(one.id)).resolves.toBe(false);
        await expect(take(ending.id, at(0))).resolves.toBe(true);
        await expect(take(ending.id, at(1))).resolves.toBe(false);
        await expect(take(inactive.id)).resolves.toBe(false);
        await expect(take(randomUUID())).resolves.toBe(false);
        await expect(stockOf(one.id)).resolves.toBe(0);
        await expect(stockOf(ending.id)).resolves.toBe(9);

        await h.transactions.run((t) => t.returnStock(one.id));
        await expect(stockOf(one.id)).resolves.toBe(1);
      });

      it('NFR-RW03: with 3 units, 10 simultaneous transactions take exactly 3', async () => {
        const parking = await added({ stock: 3 });

        const taken = await Promise.all(
          Array.from({ length: 10 }, () =>
            h.transactions.run((transaction) => transaction.takeStock(parking.id, NOW)),
          ),
        );

        expect(taken.filter(Boolean)).toHaveLength(3);
        await expect(stockOf(parking.id)).resolves.toBe(0);
      });

      it('NFR-RW04: a customer uses an Idempotency-Key once', async () => {
        const parking = await added();
        const key = randomUUID();
        await h.transactions.run((t) => t.addRedemption(redemptionOf(parking, CUSTOMER, key)));

        await expect(
          h.transactions.run((t) => t.addRedemption(redemptionOf(parking, CUSTOMER, key))),
        ).rejects.toThrow(IdempotencyKeyTakenError);
        await expect(
          h.transactions.run((t) => t.addRedemption(redemptionOf(parking, OTHER_CUSTOMER, key))),
        ).resolves.toBeUndefined();
      });

      it('FR-RW05: saves a transition only from the status it started from', async () => {
        const redemption = redemptionOf(await added());
        await h.transactions.run((t) => t.addRedemption(redemption));
        redemption.issue('voucher-1', at(1));

        await expect(
          h.transactions.run((t) => t.saveRedemption(redemption, 'FAILED')),
        ).resolves.toBe(false);
        await expect(
          h.transactions.run((t) => t.saveRedemption(redemption, 'PENDING_DEBIT')),
        ).resolves.toBe(true);
        await expect(h.transactions.run((t) => t.findRedemption(redemption.id))).resolves.toEqual(
          redemption,
        );
        await expect(
          h.transactions.run((t) => t.saveRedemption(redemption, 'PENDING_DEBIT')),
        ).resolves.toBe(false);
        await expect(h.transactions.run((t) => t.findRedemption(randomUUID()))).resolves.toBeNull();
      });

      it('NFR-RW01 NFR-RW05: a voucher code is unique', async () => {
        const parking = await added();
        const first = voucherOf(redemptionOf(parking), NOW, 'SAMECODE0000');
        await h.transactions.run((t) => t.addVoucher(first));

        await expect(
          h.transactions.run((t) =>
            t.addVoucher(voucherOf(redemptionOf(parking), NOW, 'SAMECODE0000')),
          ),
        ).rejects.toThrow(VoucherCodeTakenError);
        await expect(h.vouchers.findByCode('SAMECODE0000')).resolves.toEqual(first);
      });
    });

    describe('redemptions', () => {
      it('NFR-RW04: finds a redemption by its customer and key', async () => {
        const parking = await added();
        const key = randomUUID();
        const mine = redemptionOf(parking, CUSTOMER, key);
        await h.transactions.run((t) => t.addRedemption(mine));

        await expect(h.redemptions.findByIdempotencyKey(CUSTOMER, key)).resolves.toEqual(mine);
        await expect(h.redemptions.findByIdempotencyKey(OTHER_CUSTOMER, key)).resolves.toBeNull();
        await expect(
          h.redemptions.findByIdempotencyKey(CUSTOMER, randomUUID()),
        ).resolves.toBeNull();
        await expect(h.redemptions.findById(randomUUID())).resolves.toBeNull();
      });

      it('FR-RW08: finds the pending redemptions past their deadline, oldest first', async () => {
        const parking = await added();
        const older = redemptionOf(parking, CUSTOMER, randomUUID(), at(0));
        const newer = redemptionOf(parking, CUSTOMER, randomUUID(), at(1_000));
        const settled = redemptionOf(parking, CUSTOMER, randomUUID(), at(0));
        settled.fail('INSUFFICIENT_BALANCE', at(10));
        for (const redemption of [newer, settled, older]) {
          await h.transactions.run((t) => t.addRedemption(redemption));
        }
        const overdue = async (now: Date, limit = 10) =>
          (await h.redemptions.findOverdue(now, limit)).map((redemption) => redemption.id);

        await expect(overdue(at(60_000))).resolves.toEqual([]);
        await expect(overdue(at(60_001))).resolves.toEqual([older.id]);
        await expect(overdue(at(61_001))).resolves.toEqual([older.id, newer.id]);
        await expect(overdue(at(61_001), 1)).resolves.toEqual([older.id]);
      });
    });

    describe('vouchers', () => {
      async function stored(customerId: string, issuedAt: Date): Promise<Voucher> {
        const voucher = voucherOf(redemptionOf(await added(), customerId), issuedAt);
        await h.transactions.run((t) => t.addVoucher(voucher));
        return voucher;
      }

      it('FR-RW10: lists a customer’s vouchers by status at an instant, newest first', async () => {
        const now = at(0);
        const expired = await stored(CUSTOMER, at(-30 * DAY));
        const lastMoment = await stored(CUSTOMER, at(-30 * DAY + 1));
        const used = await stored(CUSTOMER, at(-DAY));
        used.use({ now, actorId: 'admin' });
        await expect(h.vouchers.saveUse(used)).resolves.toBe(true);
        await stored(OTHER_CUSTOMER, now);
        const list = async (status: 'ISSUED' | 'USED' | 'EXPIRED' | null) =>
          (
            await h.vouchers.listByCustomer(CUSTOMER, { status, now, offset: 0, limit: 10 })
          ).items.map((voucher) => voucher.id);

        await expect(list(null)).resolves.toEqual([used.id, lastMoment.id, expired.id]);
        await expect(list('ISSUED')).resolves.toEqual([lastMoment.id]);
        await expect(list('EXPIRED')).resolves.toEqual([expired.id]);
        await expect(list('USED')).resolves.toEqual([used.id]);
        await expect(h.vouchers.findById(used.id)).resolves.toEqual(used);
      });

      it('FR-RW10: pages with the total', async () => {
        await stored(CUSTOMER, at(-3));
        const middle = await stored(CUSTOMER, at(-2));
        await stored(CUSTOMER, at(-1));

        const page = await h.vouchers.listByCustomer(CUSTOMER, {
          status: null,
          now: NOW,
          offset: 1,
          limit: 1,
        });
        expect(page.items.map((voucher) => voucher.id)).toEqual([middle.id]);
        expect(page.total).toBe(3);
      });

      it('FR-RW09: stores a use once', async () => {
        const voucher = await stored(CUSTOMER, NOW);
        const first = Voucher.restore(voucher.toProps());
        const second = Voucher.restore(voucher.toProps());
        first.use({ now: at(1), actorId: 'first' });
        second.use({ now: at(2), actorId: 'second' });

        await expect(h.vouchers.saveUse(first)).resolves.toBe(true);
        await expect(h.vouchers.saveUse(second)).resolves.toBe(false);
        expect((await h.vouchers.findById(voucher.id))?.toProps()).toMatchObject({
          usedAt: at(1),
          usedBy: 'first',
        });
        await expect(h.vouchers.findByCode('NOSUCHCODE00')).resolves.toBeNull();
        await expect(h.vouchers.findById(randomUUID())).resolves.toBeNull();
      });
    });
  });
}
