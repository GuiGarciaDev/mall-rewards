import {
  ADMIN,
  at,
  CUSTOMER,
  DAY,
  OTHER_CUSTOMER,
  reward,
  world,
  type World,
} from '../../test/fakes';
import { VoucherAlreadyUsedError, VoucherExpiredError } from '../domain/errors';
import { Redemption } from '../domain/redemption';
import { Voucher } from '../domain/voucher';
import { VoucherNotFoundError } from './errors';
import type { VoucherRepository } from './ports';
import { GetMyVoucher, ListMyVouchers, UseVoucher } from './vouchers';

let w: World;
let vouchers = 0;

beforeEach(() => {
  w = world();
});

/** A voucher stored as the saga leaves it, issued `issuedAgo` before now. */
async function issued(customerId = CUSTOMER, issuedAgo = 0): Promise<Voucher> {
  vouchers += 1;
  const id = `00000000-0000-4000-8000-${String(vouchers).padStart(12, '0')}`;
  const redemption = Redemption.request({
    id,
    customerId,
    reward: reward(),
    idempotencyKey: id,
    now: at(-issuedAgo),
    timeoutMs: 60_000,
  });
  const voucher = Voucher.issue({
    id,
    code: `ABCD${String(vouchers).padStart(8, '0')}`,
    redemption,
    now: at(-issuedAgo),
  });
  await w.transactions.run((transaction) => transaction.addVoucher(voucher));
  return voucher;
}

describe('ListMyVouchers', () => {
  const list = (status: 'ISSUED' | 'USED' | 'EXPIRED' | null, offset = 0, limit = 10) =>
    new ListMyVouchers(w.vouchers, w.clock).execute({
      customerId: CUSTOMER,
      status,
      offset,
      limit,
    });

  it('FR-RW10: lists the customer’s own vouchers, newest first, by status', async () => {
    const expired = await issued(CUSTOMER, 30 * DAY);
    const used = await issued(CUSTOMER, 2 * DAY);
    const valid = await issued(CUSTOMER, DAY);
    await issued(OTHER_CUSTOMER);
    await new UseVoucher(w.vouchers, w.clock).execute({ code: used.code, actorId: ADMIN });

    const all = await list(null);
    expect(all.now).toEqual(w.clock.now());
    expect(all.page.total).toBe(3);
    expect(all.page.items.map((voucher) => voucher.id)).toEqual([valid.id, used.id, expired.id]);
    expect((await list('ISSUED')).page.items.map((voucher) => voucher.id)).toEqual([valid.id]);
    expect((await list('USED')).page.items.map((voucher) => voucher.id)).toEqual([used.id]);
    expect((await list('EXPIRED')).page.items.map((voucher) => voucher.id)).toEqual([expired.id]);
  });

  it('FR-RW10: pages', async () => {
    await issued(CUSTOMER, 3 * DAY);
    const middle = await issued(CUSTOMER, 2 * DAY);
    await issued(CUSTOMER, DAY);

    const page = await list(null, 1, 1);
    expect(page.page.items.map((voucher) => voucher.id)).toEqual([middle.id]);
    expect(page.page.total).toBe(3);
  });
});

describe('GetMyVoucher', () => {
  it('FR-RW10: one of the customer’s vouchers, and no one else’s', async () => {
    const mine = await issued();
    const get = new GetMyVoucher(w.vouchers, w.clock);

    await expect(get.execute({ customerId: CUSTOMER, voucherId: mine.id })).resolves.toEqual({
      voucher: mine,
      now: w.clock.now(),
    });
    await expect(get.execute({ customerId: OTHER_CUSTOMER, voucherId: mine.id })).rejects.toThrow(
      VoucherNotFoundError,
    );
    await expect(get.execute({ customerId: CUSTOMER, voucherId: 'nope' })).rejects.toThrow(
      VoucherNotFoundError,
    );
  });
});

describe('UseVoucher', () => {
  const use = (code: string, vouchersRepository: VoucherRepository = w.vouchers) =>
    new UseVoucher(vouchersRepository, w.clock).execute({ code, actorId: ADMIN });

  it('FR-RW09 FR-RW11: the admin validates a voucher by its code, as typed', async () => {
    const voucher = await issued();
    const typed = `${voucher.code.slice(0, 4).toLowerCase()}-${voucher.code.slice(4, 8)}-${voucher.code.slice(8)}`;

    const result = await use(typed);

    expect(result.now).toEqual(w.clock.now());
    expect(result.voucher.statusAt(result.now)).toBe('USED');
    expect((await w.vouchers.findById(voucher.id))?.toProps()).toMatchObject({
      usedAt: w.clock.now(),
      usedBy: ADMIN,
    });
  });

  it('FR-RW09: a second use is refused', async () => {
    const voucher = await issued();
    await use(voucher.code);
    w.clock.advanceBy(1_000);

    await expect(use(voucher.code)).rejects.toThrow(VoucherAlreadyUsedError);
    expect((await w.vouchers.findById(voucher.id))?.toProps().usedAt).toEqual(at(0));
  });

  it('FR-RW09: a voucher 30 days old is expired; a moment before, it is not', async () => {
    const old = await issued(CUSTOMER, 30 * DAY);
    const almost = await issued(CUSTOMER, 30 * DAY - 1);

    await expect(use(old.code)).rejects.toThrow(VoucherExpiredError);
    await expect(use(almost.code)).resolves.toMatchObject({ now: w.clock.now() });
    expect((await w.vouchers.findById(old.id))?.toProps().usedAt).toBeNull();
  });

  it('FR-RW09: a use that loses to a simultaneous one is refused', async () => {
    const voucher = await issued();
    const repository: VoucherRepository = {
      findById: (id) => w.vouchers.findById(id),
      findByCode: (code) => w.vouchers.findByCode(code),
      listByCustomer: (customerId, query) => w.vouchers.listByCustomer(customerId, query),
      saveUse: () => Promise.resolve(false),
    };

    await expect(use(voucher.code, repository)).rejects.toThrow(VoucherAlreadyUsedError);
  });

  it('FR-RW09: an unknown or malformed code is not found', async () => {
    await expect(use('ZZZZ-ZZZZ-ZZZZ')).rejects.toThrow(VoucherNotFoundError);
    await expect(use('not a code')).rejects.toThrow(VoucherNotFoundError);
  });
});
