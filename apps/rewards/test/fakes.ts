import { FixedClock, SequentialIdGenerator } from '@mall/testing';
import type { VoucherCodeGenerator } from '../src/application/ports';
import { Reward } from '../src/domain/reward';
import type { StoreCopy } from '../src/domain/store';
import { VOUCHER_CODE_ALPHABET } from '../src/domain/voucher';
import {
  InMemoryCatalog,
  InMemoryRedemptionLock,
  InMemoryRedemptions,
  InMemoryRewardsDatabase,
  InMemoryStoreDirectory,
  InMemoryTransactions,
  InMemoryVouchers,
} from '../src/infra/memory/in-memory-rewards-database';

export {
  InMemoryCatalog,
  InMemoryRedemptionLock,
  InMemoryRedemptions,
  InMemoryRewardsDatabase,
  InMemoryStoreDirectory,
  InMemoryTransactions,
  InMemoryVouchers,
};

export const NOW = new Date('2026-12-10T12:00:00.000Z');
export const CUSTOMER = '00000000-0000-4000-8000-0000000000c1';
export const OTHER_CUSTOMER = '00000000-0000-4000-8000-0000000000c2';
export const ADMIN = '00000000-0000-4000-8000-0000000000a1';
export const STORE = '00000000-0000-4000-8000-00000000005a';
export const MINUTE = 60_000;
export const DAY = 24 * 60 * MINUTE;

export const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs);

/** Codes drawn in order: the queued ones first, then `000000000001`, `000000000002`… */
export class QueuedVoucherCodes implements VoucherCodeGenerator {
  readonly queue: string[] = [];
  private counter = 0;

  generate(): string {
    const next = this.queue.shift();
    if (next !== undefined) {
      return next;
    }
    this.counter += 1;
    let code = '';
    for (let value = this.counter; value > 0; value = Math.floor(value / 32)) {
      code = (VOUCHER_CODE_ALPHABET[value % 32] ?? '0') + code;
    }
    return code.padStart(12, '0');
  }
}

export function store(overrides: Partial<StoreCopy> = {}): StoreCopy {
  return {
    storeId: STORE,
    name: 'Sneaker Shop',
    category: 'FASHION',
    active: true,
    revision: 1,
    ...overrides,
  };
}

export type RewardInput = Parameters<typeof Reward.create>[0];

export function reward(overrides: Partial<RewardInput> = {}): Reward {
  return Reward.create({
    id: crypto.randomUUID(),
    title: '2 hours of parking',
    description: '',
    details: { type: 'PARKING', hours: 2 },
    pointsCost: 300,
    stock: 10,
    displayFrom: at(-DAY),
    displayUntil: null,
    fundedBy: 'MALL',
    createdBy: ADMIN,
    now: at(-DAY),
    ...overrides,
  });
}

/** Every in-memory adapter over one database, with a fixed clock and sequential ids. */
export function world() {
  const database = new InMemoryRewardsDatabase();
  return {
    database,
    clock: new FixedClock(NOW),
    ids: new SequentialIdGenerator(),
    codes: new QueuedVoucherCodes(),
    catalog: new InMemoryCatalog(database),
    stores: new InMemoryStoreDirectory(database),
    redemptions: new InMemoryRedemptions(database),
    vouchers: new InMemoryVouchers(database),
    transactions: new InMemoryTransactions(database),
    lock: new InMemoryRedemptionLock(),
  };
}

export type World = ReturnType<typeof world>;
