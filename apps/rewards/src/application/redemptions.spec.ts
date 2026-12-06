import { DebitRequested, RedemptionCancelled } from '@mall/contracts';
import {
  at,
  CUSTOMER,
  OTHER_CUSTOMER,
  reward,
  STORE,
  store,
  world,
  type World,
} from '../../test/fakes';
import {
  OutOfStockError,
  RewardNotAvailableError,
  UnexpectedSagaMessageError,
} from '../domain/errors';
import type { Reward } from '../domain/reward';
import type { Voucher } from '../domain/voucher';
import {
  ConcurrentTransitionError,
  IdempotencyKeyReusedError,
  RedemptionInProgressError,
  RedemptionNotFoundError,
  RewardNotFoundError,
  UnknownRedemptionError,
  VoucherCodeTakenError,
} from './errors';
import type { RedemptionLock, RedemptionRepository, Transactions } from './ports';
import {
  ConfirmDebit,
  ExpireOverdueRedemptions,
  GetRedemption,
  RejectDebit,
  RequestRedemption,
} from './redemptions';

const TIMEOUT_MS = 60_000;
const KEY = '00000000-0000-4000-8000-0000000000e1';
const OTHER_KEY = '00000000-0000-4000-8000-0000000000e2';
let messages = 0;
const message = () => {
  messages += 1;
  return { consumer: 'rewards.debits', messageId: `message-${String(messages)}` };
};

let w: World;

function request(overrides: { lock?: RedemptionLock; transactions?: Transactions } = {}) {
  return new RequestRedemption(
    w.catalog,
    w.stores,
    w.redemptions,
    overrides.transactions ?? w.transactions,
    overrides.lock ?? w.lock,
    w.ids,
    w.clock,
    { debitTimeoutMs: TIMEOUT_MS },
  );
}

function confirm(transactions: Transactions = w.transactions) {
  return new ConfirmDebit(transactions, w.codes, w.ids, w.clock);
}

function reject() {
  return new RejectDebit(w.transactions, w.clock);
}

function expire(redemptions: RedemptionRepository = w.redemptions) {
  return new ExpireOverdueRedemptions(redemptions, w.transactions, w.clock);
}

async function stocked(overrides: Parameters<typeof reward>[0] = {}): Promise<Reward> {
  const created = reward(overrides);
  await w.catalog.add(created);
  return created;
}

async function stockOf(rewardId: string): Promise<number | undefined> {
  return (await w.catalog.findById(rewardId))?.stock;
}

async function pending(rewardId: string, customerId = CUSTOMER, key = KEY) {
  return (await request().execute({ customerId, rewardId, idempotencyKey: key })).redemption;
}

async function hide(rewardId: string): Promise<void> {
  const found = await w.catalog.findById(rewardId);
  if (found === null) {
    throw new Error(`no reward ${rewardId}`);
  }
  found.change({ active: false }, w.clock.now());
  await w.catalog.save(found);
}

async function voucherOf(redemptionId: string): Promise<Voucher> {
  const voucherId = (await w.redemptions.findById(redemptionId))?.toProps().voucherId;
  const voucher =
    voucherId === undefined || voucherId === null ? null : await w.vouchers.findById(voucherId);
  if (voucher === null) {
    throw new Error(`no voucher for redemption ${redemptionId}`);
  }
  return voucher;
}

function rejectionsOf(results: PromiseSettledResult<unknown>[]): unknown[] {
  return results.flatMap((result): unknown[] =>
    result.status === 'rejected' ? [result.reason as unknown] : [],
  );
}

const passThrough: RedemptionLock = { run: (_customer, _reward, work) => work() };

beforeEach(() => {
  w = world();
});

describe('RequestRedemption', () => {
  it('FR-RW05: reserves a unit, waits for the debit and asks the Wallet for the cost', async () => {
    const parking = await stocked({ pointsCost: 300, stock: 3 });

    const result = await request().execute({
      customerId: CUSTOMER,
      rewardId: parking.id,
      idempotencyKey: KEY,
    });

    expect(result.created).toBe(true);
    expect(result.redemption.toProps()).toMatchObject({
      customerId: CUSTOMER,
      status: 'PENDING_DEBIT',
      idempotencyKey: KEY,
      requestedAt: w.clock.now(),
      debitDeadline: at(TIMEOUT_MS),
      reward: { rewardId: parking.id, pointsCost: 300 },
    });
    await expect(stockOf(parking.id)).resolves.toBe(2);
    await expect(w.redemptions.findById(result.redemption.id)).resolves.toEqual(result.redemption);
    expect(w.database.published).toEqual([
      {
        contract: DebitRequested,
        payload: {
          redemptionId: result.redemption.id,
          customerId: CUSTOMER,
          points: 300,
          requestedAt: w.clock.now().toISOString(),
        },
      },
    ]);
  });

  it('NFR-RW04: the same Idempotency-Key gives the same redemption, and reserves nothing more', async () => {
    const parking = await stocked({ stock: 3 });
    const first = await pending(parking.id);

    const again = await request().execute({
      customerId: CUSTOMER,
      rewardId: parking.id,
      idempotencyKey: KEY,
    });

    expect(again).toEqual({ redemption: first, created: false });
    await expect(stockOf(parking.id)).resolves.toBe(2);
    expect(w.database.published).toHaveLength(1);
  });

  it('NFR-RW04: a retry gets its redemption even once the reward sold out or left the catalog', async () => {
    const parking = await stocked({ stock: 1 });
    const first = await pending(parking.id);
    await hide(parking.id);

    await expect(
      request().execute({ customerId: CUSTOMER, rewardId: parking.id, idempotencyKey: KEY }),
    ).resolves.toEqual({ redemption: first, created: false });
  });

  it('NFR-RW04: a key is the customer’s own', async () => {
    const parking = await stocked({ stock: 3 });
    const mine = await pending(parking.id, CUSTOMER, KEY);
    const theirs = await pending(parking.id, OTHER_CUSTOMER, KEY);

    expect(theirs.id).not.toBe(mine.id);
    await expect(stockOf(parking.id)).resolves.toBe(1);
  });

  it('NFR-RW04: a key reused for another reward is refused', async () => {
    const parking = await stocked();
    const cinema = await stocked({ details: { type: 'CINEMA', tickets: 1 } });
    await pending(parking.id);

    await expect(
      request().execute({ customerId: CUSTOMER, rewardId: cinema.id, idempotencyKey: KEY }),
    ).rejects.toThrow(IdempotencyKeyReusedError);
    await expect(stockOf(cinema.id)).resolves.toBe(10);
  });

  it('NFR-RW04: without the lock, simultaneous requests with one key still make one redemption', async () => {
    const parking = await stocked({ stock: 5 });

    const results = await Promise.all(
      Array.from({ length: 4 }, () =>
        request({ lock: passThrough }).execute({
          customerId: CUSTOMER,
          rewardId: parking.id,
          idempotencyKey: KEY,
        }),
      ),
    );

    const ids = new Set(results.map((result) => result.redemption.id));
    expect(ids.size).toBe(1);
    expect(results.filter((result) => result.created)).toHaveLength(1);
    await expect(stockOf(parking.id)).resolves.toBe(4);
    expect(w.database.published).toHaveLength(1);
  });

  it('NFR-RW04: a request is refused while another of the customer holds the lock', async () => {
    const parking = await stocked();
    w.lock.busy.add(`${CUSTOMER}:${parking.id}`);

    await expect(
      request().execute({ customerId: CUSTOMER, rewardId: parking.id, idempotencyKey: KEY }),
    ).rejects.toThrow(RedemptionInProgressError);
    await expect(stockOf(parking.id)).resolves.toBe(10);
  });

  it('NFR-RW03: with 3 units, 10 simultaneous redemptions reserve exactly 3', async () => {
    const parking = await stocked({ stock: 3 });

    const results = await Promise.allSettled(
      Array.from({ length: 10 }, (_value, index) =>
        request().execute({
          customerId: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
          rewardId: parking.id,
          idempotencyKey: KEY,
        }),
      ),
    );

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(3);
    const refusals = rejectionsOf(results);
    expect(refusals).toHaveLength(7);
    expect(refusals.every((reason) => reason instanceof OutOfStockError)).toBe(true);
    await expect(stockOf(parking.id)).resolves.toBe(0);
    expect(w.database.published).toHaveLength(3);
  });

  it('NFR-RW03: a unit taken between the check and the reservation leaves nothing behind', async () => {
    const parking = await stocked({ stock: 1 });
    const racing: Transactions = {
      run: async (work) => {
        await w.catalog.adjustStock(parking.id, -1, 1_000);
        return w.transactions.run(work);
      },
    };

    await expect(
      request({ transactions: racing }).execute({
        customerId: CUSTOMER,
        rewardId: parking.id,
        idempotencyKey: KEY,
      }),
    ).rejects.toThrow(OutOfStockError);
    await expect(w.redemptions.findByIdempotencyKey(CUSTOMER, KEY)).resolves.toBeNull();
    expect(w.database.published).toEqual([]);
  });

  it('FR-RW05: an unknown reward is not found', async () => {
    await expect(
      request().execute({ customerId: CUSTOMER, rewardId: 'nope', idempotencyKey: KEY }),
    ).rejects.toThrow(RewardNotFoundError);
  });

  it('FR-RW05: a reward out of stock or not displayed is refused', async () => {
    const empty = await stocked({ stock: 0 });
    const later = await stocked({ displayFrom: at(1), now: at(-1) });

    await expect(pending(empty.id)).rejects.toThrow(OutOfStockError);
    await expect(pending(later.id, CUSTOMER, OTHER_KEY)).rejects.toThrow(RewardNotAvailableError);
    expect(w.database.published).toEqual([]);
  });

  it('FR-RW04 FR-RW05: a store discount is redeemable only while its store is active', async () => {
    const discount = await stocked({
      details: { type: 'STORE_DISCOUNT', storeId: STORE, percentOff: 10 },
    });

    await expect(pending(discount.id)).rejects.toThrow(RewardNotAvailableError);
    await w.stores.apply(store({ active: false }));
    await expect(pending(discount.id)).rejects.toThrow(RewardNotAvailableError);
    await w.stores.apply(store({ active: true, revision: 2 }));
    await expect(pending(discount.id)).resolves.toMatchObject({ status: 'PENDING_DEBIT' });
    await expect(stockOf(discount.id)).resolves.toBe(9);
  });
});

describe('GetRedemption', () => {
  it('FR-RW05: the customer follows their own redemption, and no one else’s', async () => {
    const redemption = await pending((await stocked()).id);
    const get = new GetRedemption(w.redemptions);

    await expect(
      get.execute({ customerId: CUSTOMER, redemptionId: redemption.id }),
    ).resolves.toEqual(redemption);
    await expect(
      get.execute({ customerId: OTHER_CUSTOMER, redemptionId: redemption.id }),
    ).rejects.toThrow(RedemptionNotFoundError);
    await expect(get.execute({ customerId: CUSTOMER, redemptionId: 'nope' })).rejects.toThrow(
      RedemptionNotFoundError,
    );
  });
});

describe('ConfirmDebit', () => {
  it('FR-RW06: the debit issues a voucher with a unique code', async () => {
    const parking = await stocked();
    const redemption = await pending(parking.id);
    w.clock.advanceBy(2_000);

    const result = await confirm().execute({
      redemptionId: redemption.id,
      customerId: CUSTOMER,
      message: message(),
    });

    expect(result).toBe('issued');
    const stored = await w.redemptions.findById(redemption.id);
    expect(stored?.toProps()).toMatchObject({ status: 'ISSUED', settledAt: at(2_000) });
    expect((await voucherOf(redemption.id)).toProps()).toMatchObject({
      code: '000000000001',
      redemptionId: redemption.id,
      customerId: CUSTOMER,
      issuedAt: at(2_000),
      reward: { rewardId: parking.id },
    });
    await expect(stockOf(parking.id)).resolves.toBe(9);
  });

  it('NFR-G07: the same message twice issues one voucher', async () => {
    const redemption = await pending((await stocked()).id);
    const once = message();

    await confirm().execute({ redemptionId: redemption.id, customerId: CUSTOMER, message: once });
    const again = await confirm().execute({
      redemptionId: redemption.id,
      customerId: CUSTOMER,
      message: once,
    });

    expect(again).toBe('already-processed');
    const page = await w.vouchers.listByCustomer(CUSTOMER, {
      status: null,
      now: w.clock.now(),
      offset: 0,
      limit: 10,
    });
    expect(page.total).toBe(1);
  });

  it('FR-RW06: another debit of an issued redemption changes nothing', async () => {
    const redemption = await pending((await stocked()).id);
    await confirm().execute({
      redemptionId: redemption.id,
      customerId: CUSTOMER,
      message: message(),
    });
    const issued = await w.redemptions.findById(redemption.id);

    await expect(
      confirm().execute({ redemptionId: redemption.id, customerId: CUSTOMER, message: message() }),
    ).resolves.toBe('duplicate');
    await expect(w.redemptions.findById(redemption.id)).resolves.toEqual(issued);
  });

  it('FR-RW08: a debit after the timeout cancels the redemption, once', async () => {
    const parking = await stocked();
    const redemption = await pending(parking.id);
    w.clock.advanceBy(TIMEOUT_MS + 1);
    await expect(expire().execute({ limit: 10 })).resolves.toBe(1);

    await expect(
      confirm().execute({ redemptionId: redemption.id, customerId: CUSTOMER, message: message() }),
    ).resolves.toBe('cancelled');
    await expect(
      confirm().execute({ redemptionId: redemption.id, customerId: CUSTOMER, message: message() }),
    ).resolves.toBe('duplicate');

    expect(w.database.published.map((event) => event.contract.type)).toEqual([
      'DebitRequested',
      'RedemptionCancelled',
    ]);
    expect(w.database.published[1]).toEqual({
      contract: RedemptionCancelled,
      payload: {
        redemptionId: redemption.id,
        customerId: CUSTOMER,
        cancelledAt: at(TIMEOUT_MS + 1).toISOString(),
      },
    });
    expect((await w.redemptions.findById(redemption.id))?.toProps()).toMatchObject({
      status: 'FAILED',
      failureReason: 'TIMEOUT',
      cancelledAt: at(TIMEOUT_MS + 1),
      voucherId: null,
    });
    await expect(stockOf(parking.id)).resolves.toBe(10);
  });

  it('FR-RW07: a debit of a redemption rejected for its balance is a bug, and nothing is kept', async () => {
    const redemption = await pending((await stocked()).id);
    await reject().execute({
      redemptionId: redemption.id,
      customerId: CUSTOMER,
      message: message(),
    });
    const once = message();

    await expect(
      confirm().execute({ redemptionId: redemption.id, customerId: CUSTOMER, message: once }),
    ).rejects.toThrow(UnexpectedSagaMessageError);
    await expect(
      confirm().execute({ redemptionId: redemption.id, customerId: CUSTOMER, message: once }),
    ).rejects.toThrow(UnexpectedSagaMessageError);
  });

  it('FR-RW06: a debit of an unknown redemption, or of another customer, is refused', async () => {
    const redemption = await pending((await stocked()).id);

    await expect(
      confirm().execute({ redemptionId: 'nope', customerId: CUSTOMER, message: message() }),
    ).rejects.toThrow(new UnknownRedemptionError('nope'));
    await expect(
      confirm().execute({
        redemptionId: redemption.id,
        customerId: OTHER_CUSTOMER,
        message: message(),
      }),
    ).rejects.toThrow(UnknownRedemptionError);
    expect((await w.redemptions.findById(redemption.id))?.status).toBe('PENDING_DEBIT');
  });

  it('NFR-RW05: a code already taken is drawn again', async () => {
    const parking = await stocked();
    const first = await pending(parking.id, CUSTOMER, KEY);
    const second = await pending(parking.id, OTHER_CUSTOMER, KEY);
    await confirm().execute({ redemptionId: first.id, customerId: CUSTOMER, message: message() });
    w.codes.queue.push('000000000001', '000000000001');

    await expect(
      confirm().execute({
        redemptionId: second.id,
        customerId: OTHER_CUSTOMER,
        message: message(),
      }),
    ).resolves.toBe('issued');

    expect((await voucherOf(second.id)).code).toBe('000000000002');
  });

  it('NFR-RW05: after three taken codes the message is retried later', async () => {
    const parking = await stocked();
    const first = await pending(parking.id, CUSTOMER, KEY);
    const second = await pending(parking.id, OTHER_CUSTOMER, KEY);
    await confirm().execute({ redemptionId: first.id, customerId: CUSTOMER, message: message() });
    w.codes.queue.push('000000000001', '000000000001', '000000000001');

    await expect(
      confirm().execute({
        redemptionId: second.id,
        customerId: OTHER_CUSTOMER,
        message: message(),
      }),
    ).rejects.toThrow(VoucherCodeTakenError);
    expect((await w.redemptions.findById(second.id))?.status).toBe('PENDING_DEBIT');
  });

  it('FR-RW06: a transition another one beat is discarded and retried', async () => {
    const redemption = await pending((await stocked()).id);
    const losing: Transactions = {
      run: (work) =>
        w.transactions.run((transaction) =>
          work({ ...bound(transaction), saveRedemption: () => Promise.resolve(false) }),
        ),
    };

    await expect(
      confirm(losing).execute({
        redemptionId: redemption.id,
        customerId: CUSTOMER,
        message: message(),
      }),
    ).rejects.toThrow(new ConcurrentTransitionError(redemption.id));
    expect((await w.redemptions.findById(redemption.id))?.status).toBe('PENDING_DEBIT');
  });
});

describe('RejectDebit', () => {
  it('FR-RW07: a rejected debit fails the redemption and releases its unit', async () => {
    const parking = await stocked({ stock: 1 });
    const redemption = await pending(parking.id);
    await expect(stockOf(parking.id)).resolves.toBe(0);
    w.clock.advanceBy(500);

    await expect(
      reject().execute({ redemptionId: redemption.id, customerId: CUSTOMER, message: message() }),
    ).resolves.toBe('failed');

    expect((await w.redemptions.findById(redemption.id))?.toProps()).toMatchObject({
      status: 'FAILED',
      failureReason: 'INSUFFICIENT_BALANCE',
      settledAt: at(500),
    });
    await expect(stockOf(parking.id)).resolves.toBe(1);
  });

  it('NFR-G07 FR-RW07: the same rejection twice releases the unit once', async () => {
    const parking = await stocked({ stock: 2 });
    const redemption = await pending(parking.id);
    const once = message();

    await reject().execute({ redemptionId: redemption.id, customerId: CUSTOMER, message: once });
    await expect(
      reject().execute({ redemptionId: redemption.id, customerId: CUSTOMER, message: once }),
    ).resolves.toBe('already-processed');
    await expect(stockOf(parking.id)).resolves.toBe(2);
  });

  it('FR-RW08: a rejection after the timeout releases nothing more', async () => {
    const parking = await stocked({ stock: 2 });
    const redemption = await pending(parking.id);
    w.clock.advanceBy(TIMEOUT_MS + 1);
    await expire().execute({ limit: 10 });

    await expect(
      reject().execute({ redemptionId: redemption.id, customerId: CUSTOMER, message: message() }),
    ).resolves.toBe('already-failed');
    await expect(stockOf(parking.id)).resolves.toBe(2);
    expect((await w.redemptions.findById(redemption.id))?.failureReason).toBe('TIMEOUT');
  });

  it('FR-RW07: a rejection of an issued redemption is a bug', async () => {
    const redemption = await pending((await stocked()).id);
    await confirm().execute({
      redemptionId: redemption.id,
      customerId: CUSTOMER,
      message: message(),
    });

    await expect(
      reject().execute({ redemptionId: redemption.id, customerId: CUSTOMER, message: message() }),
    ).rejects.toThrow(UnexpectedSagaMessageError);
    await expect(
      reject().execute({ redemptionId: 'nope', customerId: CUSTOMER, message: message() }),
    ).rejects.toThrow(UnknownRedemptionError);
  });
});

describe('ExpireOverdueRedemptions', () => {
  it('FR-RW08: fails a redemption pending for more than 60 s and releases its unit', async () => {
    const parking = await stocked({ stock: 1 });
    const redemption = await pending(parking.id);

    w.clock.advanceBy(TIMEOUT_MS);
    await expect(expire().execute({ limit: 10 })).resolves.toBe(0);
    await expect(stockOf(parking.id)).resolves.toBe(0);

    w.clock.advanceBy(1);
    await expect(expire().execute({ limit: 10 })).resolves.toBe(1);
    expect((await w.redemptions.findById(redemption.id))?.toProps()).toMatchObject({
      status: 'FAILED',
      failureReason: 'TIMEOUT',
      settledAt: at(TIMEOUT_MS + 1),
    });
    await expect(stockOf(parking.id)).resolves.toBe(1);
    await expect(expire().execute({ limit: 10 })).resolves.toBe(0);
  });

  it('FR-RW08: fails at most a batch per run, the oldest first', async () => {
    const parking = await stocked();
    const first = await pending(parking.id, CUSTOMER, KEY);
    w.clock.advanceBy(1_000);
    const second = await pending(parking.id, OTHER_CUSTOMER, KEY);
    w.clock.advanceBy(TIMEOUT_MS);

    await expect(expire().execute({ limit: 1 })).resolves.toBe(1);
    expect((await w.redemptions.findById(first.id))?.status).toBe('FAILED');
    expect((await w.redemptions.findById(second.id))?.status).toBe('PENDING_DEBIT');
  });

  it('FR-RW08: a redemption settled after it was found overdue is left as it is', async () => {
    const parking = await stocked({ stock: 1 });
    const redemption = await pending(parking.id);
    w.clock.advanceBy(TIMEOUT_MS + 1);
    const stale = await w.redemptions.findOverdue(w.clock.now(), 10);
    await confirm().execute({
      redemptionId: redemption.id,
      customerId: CUSTOMER,
      message: message(),
    });

    await expect(
      expire({
        findById: (id) => w.redemptions.findById(id),
        findByIdempotencyKey: (customerId, key) =>
          w.redemptions.findByIdempotencyKey(customerId, key),
        findOverdue: () => Promise.resolve(stale),
      }).execute({ limit: 10 }),
    ).resolves.toBe(0);
    expect((await w.redemptions.findById(redemption.id))?.status).toBe('ISSUED');
    await expect(stockOf(parking.id)).resolves.toBe(0);
  });
});

/** The transaction's methods, bound so they survive a spread. */
function bound<T extends object>(target: T): T {
  const copy = {} as Record<string, unknown>;
  for (const name of Object.getOwnPropertyNames(Object.getPrototypeOf(target))) {
    const value = (target as Record<string, unknown>)[name];
    if (typeof value === 'function' && name !== 'constructor') {
      copy[name] = (value as (...args: unknown[]) => unknown).bind(target);
    }
  }
  return copy as T;
}
