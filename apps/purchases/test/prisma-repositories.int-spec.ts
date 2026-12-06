import { outgoing, ValidatePurchase } from '@mall/contracts';
import { RandomIdGenerator, SystemClock } from '@mall/kernel';
import { EventOutboxWriter, PostgresOutbox } from '@mall/messaging';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { InvoiceReference } from '../src/domain/invoice-reference';
import { InvoiceKey } from '../src/domain/invoice-key';
import { Purchase } from '../src/domain/purchase';
import type { PrismaClient } from '../src/infra/prisma/generated/client';
import { PrismaPurchaseRepository } from '../src/infra/prisma/prisma-purchase.repository';
import { PrismaCustomerDirectory, PrismaStoreRepository } from '../src/infra/prisma/prisma-stores';
import { purchaseRepositoryContract } from './contracts/purchase-repository.contract';
import { storeRepositoryContract } from './contracts/store-repository.contract';
import { buildKey } from './invoice-keys';
import { queryRows, startDatabase, truncateAll } from './support';

let database: { container: StartedPostgreSqlContainer; url: string; prisma: PrismaClient };
const clock = new SystemClock();
const writer = () =>
  new EventOutboxWriter(new PostgresOutbox(clock), new RandomIdGenerator(), clock);

interface OutboxRow {
  routing_key: string;
  body: { eventType: string; payload: { purchaseId?: string } };
  headers: Record<string, string>;
  expiration_ms: number | null;
}

const outbox = () =>
  queryRows<OutboxRow>(
    database.url,
    'SELECT routing_key, body, headers, expiration_ms FROM outbox_messages ORDER BY sequence',
  );

function routeOf(row: OutboxRow): string {
  if (row.routing_key.endsWith('.delay')) {
    return `retry:${String(row.expiration_ms)}`;
  }
  if (row.routing_key.endsWith('.dlq')) {
    return `dead-letter:${String(row.headers['x-dead-letter-reason'])}`;
  }
  return row.routing_key;
}

beforeAll(async () => {
  database = await startDatabase();
});

afterAll(async () => {
  await database.prisma.$disconnect();
  await database.container.stop();
});

purchaseRepositoryContract('PrismaPurchaseRepository', async () => {
  await truncateAll(database.url);
  const repository = new PrismaPurchaseRepository(database.prisma, writer(), clock);
  return {
    repository: () => repository,
    sent: async () =>
      (await outbox()).map((row) => ({
        purchaseId: row.body.payload.purchaseId ?? '',
        route: routeOf(row),
      })),
  };
});

storeRepositoryContract('Prisma stores', async () => {
  await truncateAll(database.url);
  return {
    stores: () => new PrismaStoreRepository(database.prisma, writer()),
    customers: () => new PrismaCustomerDirectory(database.prisma, clock),
    sent: async () => (await outbox()).map((row) => row.body.eventType),
  };
});

describe('PrismaPurchaseRepository under concurrency', () => {
  const LIMIT = { day: '2026-12-10', limit: 10 };
  const keyOf = (n: number) => InvoiceKey.parse(buildKey({ number: String(n).padStart(9, '0') }));
  const purchase = (n: number, customerId: string, key = keyOf(n)) =>
    Purchase.submit({
      id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
      customerId,
      reference: InvoiceReference.fromKey(key),
      now: new Date('2026-12-10T15:00:00.000Z'),
    });

  beforeEach(async () => {
    await truncateAll(database.url);
  });

  it('FR-PU12: twenty simultaneous submissions of a customer create exactly ten', async () => {
    const repository = new PrismaPurchaseRepository(database.prisma, writer(), clock);
    const customer = '00000000-0000-4000-8000-0000000000c1';

    const outcomes = await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        repository.submit(purchase(index + 1, customer), [], LIMIT),
      ),
    );

    expect(outcomes.filter((outcome) => outcome === 'created')).toHaveLength(10);
    expect(outcomes.filter((outcome) => outcome === 'limit-reached')).toHaveLength(10);
    await expect(queryRows(database.url, 'SELECT id FROM purchases')).resolves.toHaveLength(10);
    await expect(queryRows(database.url, 'SELECT count FROM daily_submissions')).resolves.toEqual([
      { count: 10 },
    ]);
  });

  it('NFR-PU03: of simultaneous submissions of one key, exactly one is stored', async () => {
    const repository = new PrismaPurchaseRepository(database.prisma, writer(), clock);
    const key = keyOf(1);

    const outcomes = await Promise.all(
      Array.from({ length: 5 }, (_, index) =>
        repository.submit(
          purchase(index + 1, `00000000-0000-4000-8000-0000000000c${String(index + 1)}`, key),
          [],
          LIMIT,
        ),
      ),
    );

    expect(outcomes.filter((outcome) => outcome === 'created')).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome === 'duplicate')).toHaveLength(4);
    await expect(queryRows(database.url, 'SELECT id FROM purchases')).resolves.toHaveLength(1);
    await expect(
      queryRows(database.url, 'SELECT SUM(count)::int AS total FROM daily_submissions'),
    ).resolves.toEqual([{ total: 1 }]);
  });

  it('NFR-G09: a failure after the insert leaves neither the purchase, its event nor its slot', async () => {
    const repository = new PrismaPurchaseRepository(database.prisma, writer(), clock);
    const submitted = purchase(1, '00000000-0000-4000-8000-0000000000c1');
    await queryRows(database.url, 'ALTER TABLE outbox_messages RENAME TO outbox_messages_away');
    try {
      await expect(
        repository.submit(
          submitted,
          [outgoing(ValidatePurchase, { purchaseId: submitted.id })],
          LIMIT,
        ),
      ).rejects.toThrow();
    } finally {
      await queryRows(database.url, 'ALTER TABLE outbox_messages_away RENAME TO outbox_messages');
    }

    await expect(queryRows(database.url, 'SELECT id FROM purchases')).resolves.toEqual([]);
    await expect(queryRows(database.url, 'SELECT id FROM outbox_messages')).resolves.toEqual([]);
    await expect(queryRows(database.url, 'SELECT day FROM daily_submissions')).resolves.toEqual([]);
  });
});
