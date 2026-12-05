import { createLogger } from '@mall/logger';
import { EventOutboxWriter, PostgresOutbox } from '@mall/messaging';
import { FixedClock, startRedis } from '@mall/testing';
import type { StartedRedisContainer } from '@testcontainers/redis';
import { RandomIdGenerator } from '@mall/kernel';
import { Redis } from 'ioredis';
import { randomUUID } from 'node:crypto';
import { EarningRule } from '../src/domain/earning-rule';
import { LedgerEntryType, LedgerOrigin, redemptionDebit } from '../src/domain/ledger-entry';
import { PrismaEarningRuleRepository } from '../src/infra/prisma/prisma-earning-rules';
import { PrismaLedger } from '../src/infra/prisma/prisma-ledger';
import { RedisBalanceCache } from '../src/infra/redis/redis-balance-cache';
import { balanceCacheContract } from './contracts/balance-cache.contract';
import { earningRuleRepositoryContract } from './contracts/earning-rule-repository.contract';
import { ledgerContract } from './contracts/ledger.contract';
import { type Database, queryRows, startDatabase } from './support';

const T0 = new Date('2026-12-10T12:00:00.000Z');
const clock = new FixedClock(T0);
const silent = createLogger({ service: 'wallet', level: 'silent' });
let database: Database;
let redisContainer: StartedRedisContainer;
let redis: Redis;

const ledgerOf = () =>
  new PrismaLedger(
    database.prisma,
    new EventOutboxWriter(new PostgresOutbox(clock), new RandomIdGenerator(), clock),
    clock,
  );

function sql<T extends object = object>(statement: string, values: unknown[] = []) {
  return queryRows<T>(database.url, statement, values);
}

/** ADR 0018: what the ledger adds up to, for wallets only the ledger API has written. */
async function sumOfLedger(customerId: string): Promise<{ balance: string; sum: string }> {
  const [row] = await sql<{ balance: string; sum: string }>(
    `SELECT w.balance::text AS balance, COALESCE(SUM(e.points), 0)::text AS sum
       FROM wallets w LEFT JOIN ledger_entries e ON e.customer_id = w.customer_id
      WHERE w.customer_id = $1 GROUP BY w.balance`,
    [customerId],
  );
  return row ?? { balance: 'missing', sum: 'missing' };
}

async function walletWith(balance: number): Promise<string> {
  const customerId = randomUUID();
  const ledger = ledgerOf();
  await ledger.post(
    {
      id: randomUUID(),
      customerId,
      type: LedgerEntryType.CREDIT,
      points: balance,
      origin: { type: LedgerOrigin.PURCHASE, id: randomUUID() },
      rule: { ruleId: null, multiplierHundredths: 100 },
      reason: null,
      actorId: null,
      occurredAt: T0,
      recordedAt: T0,
    },
    { openWallet: true },
  );
  return customerId;
}

beforeAll(async () => {
  [database, redisContainer] = await Promise.all([startDatabase(), startRedis()]);
  redis = new Redis(redisContainer.getConnectionUrl());
});

afterAll(async () => {
  redis.disconnect();
  await database.prisma.$disconnect();
  await Promise.all([database.container.stop(), redisContainer.stop()]);
});

ledgerContract('PrismaLedger', () => {
  const ledger = ledgerOf();
  return Promise.resolve({
    ledger: () => ledger,
    sent: async (customerId) =>
      (
        await sql<{ message_type: string }>(
          `SELECT message_type FROM outbox_messages
            WHERE body -> 'payload' ->> 'customerId' = $1 ORDER BY sequence`,
          [customerId],
        )
      ).map((row) => row.message_type),
  });
});

earningRuleRepositoryContract('PrismaEarningRuleRepository', async () => {
  await sql('TRUNCATE TABLE earning_rules');
  return { rules: () => new PrismaEarningRuleRepository(database.prisma) };
});

balanceCacheContract('RedisBalanceCache', () =>
  Promise.resolve(new RedisBalanceCache(redis, 60_000, silent)),
);

describe('the wallet database', () => {
  it('NFR-WA02: 10 simultaneous debits of 20 against 100 → exactly 5 succeed and the balance is 0', async () => {
    const customerId = await walletWith(100);
    const ledger = ledgerOf();

    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        ledger.post(
          redemptionDebit({
            id: randomUUID(),
            customerId,
            redemptionId: randomUUID(),
            points: 20,
            requestedAt: T0,
            now: T0,
          }),
          { openWallet: false },
        ),
      ),
    );

    const statuses = results.map((result) => result.status);
    expect(statuses.filter((status) => status === 'posted')).toHaveLength(5);
    expect(statuses.filter((status) => status === 'insufficient-balance')).toHaveLength(5);
    const [wallet] = await sql<{ balance: string; version: string }>(
      'SELECT balance::text, version::text FROM wallets WHERE customer_id = $1',
      [customerId],
    );
    expect(wallet).toEqual({ balance: '0', version: '6' });
    const balances = await sql<{ balance_after: string }>(
      'SELECT balance_after::text FROM ledger_entries WHERE customer_id = $1 ORDER BY sequence',
      [customerId],
    );
    expect(balances.map((row) => row.balance_after)).toEqual(['100', '80', '60', '40', '20', '0']);
    await expect(sumOfLedger(customerId)).resolves.toEqual({ balance: '0', sum: '0' });
  });

  it('ADR 0018: simultaneous posts of one origin under different messages leave one entry', async () => {
    const customerId = await walletWith(100);
    const redemptionId = randomUUID();
    const ledger = ledgerOf();

    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        ledger.post(
          redemptionDebit({
            id: randomUUID(),
            customerId,
            redemptionId,
            points: 10,
            requestedAt: T0,
            now: T0,
          }),
          { openWallet: false, processed: { consumer: 'test', messageId: randomUUID() } },
        ),
      ),
    );

    expect(results.filter((result) => result.status === 'posted')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'duplicate')).toHaveLength(4);
    await expect(ledger.findWallet(customerId)).resolves.toMatchObject({ balance: 90 });
    await expect(sumOfLedger(customerId)).resolves.toEqual({ balance: '90', sum: '90' });
  });

  it('NFR-WA03: the database refuses a negative balance written directly', async () => {
    const customerId = await walletWith(10);

    await expect(
      sql('UPDATE wallets SET balance = balance - 11 WHERE customer_id = $1', [customerId]),
    ).rejects.toThrow(/wallets_balance_non_negative/);
    await expect(
      sql(
        `INSERT INTO wallets (customer_id, balance, version, created_at, updated_at)
         VALUES ($1, -1, 0, now(), now())`,
        [randomUUID()],
      ),
    ).rejects.toThrow(/wallets_balance_non_negative/);
    await expect(
      sql('UPDATE wallets SET balance = balance - 10 WHERE customer_id = $1', [customerId]),
    ).resolves.toEqual([]);
  });

  it('FR-WA05: the database refuses an entry whose sign contradicts its type, or a negative balance after', async () => {
    const customerId = await walletWith(10);
    const insert = (type: string, points: number, balanceAfter: number) =>
      sql(
        `INSERT INTO ledger_entries (id, customer_id, type, points, balance_after, origin_type,
           origin_id, occurred_at, recorded_at)
         VALUES ($1, $2, $3::"LedgerEntryType", $4, $5, 'ADMIN', $6, now(), now())`,
        [randomUUID(), customerId, type, points, balanceAfter, randomUUID()],
      );

    await expect(insert('CREDIT', -5, 5)).rejects.toThrow(/ledger_entries_points_sign/);
    await expect(insert('DEBIT', 5, 15)).rejects.toThrow(/ledger_entries_points_sign/);
    await expect(insert('ADJUSTMENT', 0, 10)).rejects.toThrow(/ledger_entries_points_sign/);
    await expect(insert('DEBIT', -5, -1)).rejects.toThrow(/ledger_entries_balance_after/);
  });

  it('FR-WA05: the ledger is append-only, even for its owner', async () => {
    const customerId = await walletWith(10);

    await expect(
      sql('UPDATE ledger_entries SET points = 1000 WHERE customer_id = $1', [customerId]),
    ).rejects.toThrow(/append-only: UPDATE/);
    await expect(
      sql('DELETE FROM ledger_entries WHERE customer_id = $1', [customerId]),
    ).rejects.toThrow(/append-only: DELETE/);
    await expect(sql('TRUNCATE TABLE ledger_entries CASCADE')).rejects.toThrow(
      /append-only: TRUNCATE/,
    );
    const [entry] = await sql<{ points: string }>(
      'SELECT points::text FROM ledger_entries WHERE customer_id = $1',
      [customerId],
    );
    expect(entry).toEqual({ points: '10' });
  });

  it('FR-WA03: the database refuses overlapping rules of one category written directly', async () => {
    await sql('TRUNCATE TABLE earning_rules');
    const insert = (category: string, from: string, until: string | null) =>
      sql(
        `INSERT INTO earning_rules (id, category, multiplier_hundredths, valid_from, valid_until,
           created_by, created_at, updated_at)
         VALUES ($1, $2, 200, $3, $4, $1, now(), now())`,
        [randomUUID(), category, from, until],
      );
    await insert('FOOD', '2026-12-01T00:00:00Z', '2026-12-10T00:00:00Z');

    await expect(insert('FOOD', '2026-12-09T23:59:59Z', null)).rejects.toThrow(
      /earning_rules_no_overlap/,
    );
    await expect(insert('FOOD', '2026-12-10T00:00:00Z', null)).resolves.toEqual([]);
    await expect(insert('BOOKS', '2026-12-05T00:00:00Z', null)).resolves.toEqual([]);
  });

  it('FR-WA03: two simultaneous overlapping rules → exactly one is stored', async () => {
    await sql('TRUNCATE TABLE earning_rules');
    const rules = new PrismaEarningRuleRepository(database.prisma);
    const make = () =>
      EarningRule.create({
        id: randomUUID(),
        category: 'HOME',
        multiplierHundredths: 300,
        validFrom: new Date('2027-01-01T00:00:00Z'),
        validUntil: null,
        createdBy: randomUUID(),
        now: T0,
      });

    const results = await Promise.allSettled([rules.add(make()), rules.add(make())]);

    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    await expect(rules.list({ category: 'HOME' })).resolves.toHaveLength(1);
  });
});

describe('RedisBalanceCache', () => {
  it('NFR-WA04: keeps a balance for its TTL', async () => {
    const customerId = randomUUID();
    await new RedisBalanceCache(redis, 30_000, silent).put({ customerId, balance: 5, version: 1 });

    const ttl = await redis.pttl(`wallet:balance:${customerId}`);

    expect(ttl).toBeGreaterThan(25_000);
    expect(ttl).toBeLessThanOrEqual(30_000);
  });

  it('NFR-WA04: with Redis away, a read is a miss and a write is ignored, without throwing', async () => {
    const away = new Redis({
      port: 1,
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 0,
      retryStrategy: () => null,
    });
    const cache = new RedisBalanceCache(away, 60_000, silent);

    await expect(cache.put({ customerId: randomUUID(), balance: 1, version: 1 })).resolves.toBe(
      undefined,
    );
    await expect(cache.get(randomUUID())).resolves.toBeNull();
    away.disconnect();
  });
});
