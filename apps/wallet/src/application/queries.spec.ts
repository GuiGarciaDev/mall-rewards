import { FixedClock, SequentialIdGenerator } from '@mall/testing';
import {
  ADMIN,
  CUSTOMER,
  InMemoryBalanceCache,
  InMemoryLedger,
  OTHER_CUSTOMER,
} from '../../test/fakes';
import { LedgerEntryType } from '../domain/ledger-entry';
import { decodeCursor, encodeCursor } from './cursor';
import { InvalidCursorError, WalletNotFoundError } from './errors';
import { AdjustBalance } from './ledger-operations';
import { GetBalance, GetStatement, GetWallet } from './queries';

const START = new Date('2026-12-10T12:00:00.000Z');
const minutes = (n: number) => new Date(START.getTime() + n * 60_000);

async function walletWithEntries(count: number) {
  const ledger = new InMemoryLedger();
  const cache = new InMemoryBalanceCache();
  const clock = new FixedClock(START);
  const adjust = new AdjustBalance(ledger, cache, new SequentialIdGenerator(), clock);
  await ledger.open(CUSTOMER);
  for (let index = 1; index <= count; index += 1) {
    clock.set(minutes(index));
    await adjust.execute({
      customerId: CUSTOMER,
      points: index % 3 === 0 ? -1 : 10,
      reason: `entry ${String(index)}`,
      actorId: ADMIN,
      idempotencyKey: `key-${String(index)}`,
    });
  }
  return { ledger, cache };
}

const query = {
  customerId: CUSTOMER,
  walletMustExist: false,
  cursor: null,
  types: [],
  from: null,
  to: null,
  limit: 20,
};

describe('wallet queries', () => {
  it('NFR-WA04: reads the balance from the cache when it has it, else from the ledger and fills it', async () => {
    const { ledger, cache } = await walletWithEntries(2);
    const getBalance = new GetBalance(ledger, cache);
    await cache.put({ customerId: OTHER_CUSTOMER, balance: 77, version: 4 });

    await expect(getBalance.execute({ customerId: OTHER_CUSTOMER })).resolves.toEqual({
      customerId: OTHER_CUSTOMER,
      balance: 77,
      version: 4,
    });

    const fresh = new InMemoryBalanceCache();
    await expect(new GetBalance(ledger, fresh).execute({ customerId: CUSTOMER })).resolves.toEqual({
      customerId: CUSTOMER,
      balance: 20,
      version: 2,
    });
    await expect(fresh.get(CUSTOMER)).resolves.toEqual({
      customerId: CUSTOMER,
      balance: 20,
      version: 2,
    });
  });

  it('NFR-WA04: with the cache away, the balance still comes from the ledger', async () => {
    const { ledger } = await walletWithEntries(1);
    const away = new InMemoryBalanceCache();
    away.unavailable = true;

    await expect(new GetBalance(ledger, away).execute({ customerId: CUSTOMER })).resolves.toEqual({
      customerId: CUSTOMER,
      balance: 10,
      version: 1,
    });
  });

  it('FR-WA08: a customer without a wallet yet has a balance of 0', async () => {
    const ledger = new InMemoryLedger();

    await expect(
      new GetBalance(ledger, new InMemoryBalanceCache()).execute({ customerId: CUSTOMER }),
    ).resolves.toEqual({ customerId: CUSTOMER, balance: 0, version: 0 });
  });

  it('FR-WA09: the admin reads a wallet from the ledger, and an unknown one is not found', async () => {
    const { ledger } = await walletWithEntries(1);

    await expect(new GetWallet(ledger).execute({ customerId: CUSTOMER })).resolves.toEqual({
      customerId: CUSTOMER,
      balance: 10,
      version: 1,
    });
    await expect(new GetWallet(ledger).execute({ customerId: OTHER_CUSTOMER })).rejects.toThrow(
      WalletNotFoundError,
    );
  });

  it('FR-WA08: pages the statement newest first, with a cursor until the last page', async () => {
    const { ledger } = await walletWithEntries(5);
    const statement = new GetStatement(ledger);

    const first = await statement.execute({ ...query, limit: 2 });
    const second = await statement.execute({ ...query, limit: 2, cursor: first.nextCursor });
    const last = await statement.execute({ ...query, limit: 2, cursor: second.nextCursor });

    expect(first.items.map((entry) => entry.sequence)).toEqual([5, 4]);
    expect(second.items.map((entry) => entry.sequence)).toEqual([3, 2]);
    expect(last.items.map((entry) => entry.sequence)).toEqual([1]);
    expect(last.nextCursor).toBeNull();
    expect(first.items.map((entry) => entry.balanceAfter)).toEqual([39, 29]);
  });

  it('FR-WA08: the cursor of a full page points past its last entry', async () => {
    const { ledger } = await walletWithEntries(5);

    const page = await new GetStatement(ledger).execute({ ...query, limit: 3 });

    expect(page.items.map((entry) => entry.sequence)).toEqual([5, 4, 3]);

    expect(decodeCursor(String(page.nextCursor))).toBe(3);
  });

  it('FR-WA09: the admin reads the statement of a wallet that exists', async () => {
    const { ledger } = await walletWithEntries(2);

    const page = await new GetStatement(ledger).execute({ ...query, walletMustExist: true });

    expect(page.items.map((entry) => entry.sequence)).toEqual([2, 1]);
  });

  it('FR-WA08: a page that ends exactly at the last entry has no cursor', async () => {
    const { ledger } = await walletWithEntries(2);

    await expect(new GetStatement(ledger).execute({ ...query, limit: 2 })).resolves.toMatchObject({
      nextCursor: null,
    });
  });

  it('FR-WA08: filters by type and by a half-open period of recording', async () => {
    const { ledger } = await walletWithEntries(6);
    const statement = new GetStatement(ledger);

    const period = await statement.execute({ ...query, from: minutes(2), to: minutes(4) });
    const typed = await statement.execute({ ...query, types: [LedgerEntryType.CREDIT] });

    expect(period.items.map((entry) => entry.sequence)).toEqual([3, 2]);
    expect(typed.items).toEqual([]);
    const adjustments = await statement.execute({
      ...query,
      types: [LedgerEntryType.ADJUSTMENT],
    });
    expect(adjustments.items).toHaveLength(6);
  });

  it('FR-WA08: refuses a malformed cursor', async () => {
    const { ledger } = await walletWithEntries(1);

    await expect(
      new GetStatement(ledger).execute({ ...query, cursor: 'not-a-cursor' }),
    ).rejects.toThrow(InvalidCursorError);
  });

  it('FR-WA09: the admin gets a 404 for an unknown wallet; a customer gets an empty page', async () => {
    const ledger = new InMemoryLedger();

    await expect(
      new GetStatement(ledger).execute({ ...query, walletMustExist: true }),
    ).rejects.toThrow(WalletNotFoundError);
    await expect(new GetStatement(ledger).execute(query)).resolves.toEqual({
      items: [],
      nextCursor: null,
    });
  });
});

describe('statement cursor', () => {
  it.each([1, 42, Number.MAX_SAFE_INTEGER])('FR-WA08: round-trips the sequence %p', (sequence) => {
    expect(decodeCursor(encodeCursor(sequence))).toBe(sequence);
  });

  it('FR-WA08: is opaque, not the bare number', () => {
    expect(encodeCursor(42)).not.toContain('42');
  });

  it.each([
    ['empty', ''],
    ['not base64 of a number', 'abc'],
    ['zero', Buffer.from('0').toString('base64url')],
    ['negative', Buffer.from('-1').toString('base64url')],
    ['a leading zero', Buffer.from('012').toString('base64url')],
    ['a fraction', Buffer.from('1.5').toString('base64url')],
    ['beyond safe integers', Buffer.from('9007199254740993').toString('base64url')],
    ['trailing text', Buffer.from('12a').toString('base64url')],
    ['trailing space', Buffer.from('12 ').toString('base64url')],
  ])('FR-WA08: refuses a cursor that is %s', (_case, cursor) => {
    expect(() => decodeCursor(cursor)).toThrow(InvalidCursorError);
  });
});
