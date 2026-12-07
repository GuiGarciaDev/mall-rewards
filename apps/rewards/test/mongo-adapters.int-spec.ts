import { createLogger } from '@mall/logger';
import { EventOutboxWriter, MongoInbox, MongoOutbox } from '@mall/messaging';
import { eventually, FixedClock, startRedis } from '@mall/testing';
import type { StartedRedisContainer } from '@testcontainers/redis';
import { Redis } from 'ioredis';
import { randomUUID } from 'node:crypto';
import { RedemptionInProgressError } from '../src/application/errors';
import {
  MongoCatalog,
  MongoRedemptions,
  MongoStoreDirectory,
  MongoTransactions,
  MongoVouchers,
} from '../src/infra/mongo/mongo-repositories';
import { RedisRedemptionLock } from '../src/infra/redis/redis-redemption-lock';
import { rewardsStoreContract } from './contracts/rewards-store.contract';
import { CUSTOMER, NOW, reward } from './fakes';
import { clearDatabase, type Database, dbOf, outboxTypes, startDatabase } from './support';

let database: Database;

beforeAll(async () => {
  database = await startDatabase();
});

afterAll(async () => {
  await database.models.connection.close();
  await database.container.stop();
});

rewardsStoreContract('MongoDB adapters', async () => {
  await clearDatabase(database.models);
  const { models } = database;
  const db = dbOf(models);
  const clock = new FixedClock(NOW);
  const ids = { generate: () => randomUUID() };
  return {
    catalog: new MongoCatalog(models),
    stores: new MongoStoreDirectory(models),
    redemptions: new MongoRedemptions(models),
    vouchers: new MongoVouchers(models),
    transactions: new MongoTransactions(
      models,
      new EventOutboxWriter(new MongoOutbox(db, clock), ids, clock),
      new MongoInbox(db, clock),
    ),
    published: () => outboxTypes(models),
  };
});

async function indexesOf(collection: string) {
  const indexes = await dbOf(database.models).collection(collection).indexes();
  return indexes.map((index) => ({
    name: index.name,
    key: index.key,
    unique: index.unique ?? false,
  }));
}

describe('the MongoDB deployment', () => {
  it('NFR-RW02: is a replica set, whose transactions keep a stock reservation only with its redemption', async () => {
    await clearDatabase(database.models);
    const db = dbOf(database.models);
    const parking = reward({ stock: 1 });
    await new MongoCatalog(database.models).add(parking);
    const transactions = new MongoTransactions(
      database.models,
      new EventOutboxWriter(
        new MongoOutbox(db, new FixedClock(NOW)),
        { generate: randomUUID },
        new FixedClock(NOW),
      ),
      new MongoInbox(db, new FixedClock(NOW)),
    );

    const hello = await db.admin().command({ hello: 1 });
    await expect(
      transactions.run(async (transaction) => {
        await transaction.takeStock(parking.id, NOW);
        throw new Error('the redemption could not be stored');
      }),
    ).rejects.toThrow('the redemption could not be stored');

    expect(hello).toMatchObject({ setName: expect.any(String) as string, isWritablePrimary: true });
    await expect(database.models.rewards.findById(parking.id).lean()).resolves.toMatchObject({
      stock: 1,
    });
  });
});

describe('the MongoDB schema of the catalog', () => {
  /** A reward document with every field but those of its type. */
  const base = () => {
    const props = reward().toProps();
    return {
      _id: randomUUID(),
      title: props.title,
      description: props.description,
      pointsCost: props.pointsCost,
      stock: props.stock,
      displayFrom: props.displayFrom,
      displayUntil: props.displayUntil,
      fundedBy: props.fundedBy,
      active: props.active,
      createdBy: props.createdBy,
      createdAt: props.createdAt,
      updatedAt: props.updatedAt,
    };
  };

  beforeEach(async () => {
    await clearDatabase(database.models);
  });

  it('NFR-RW01: a PARKING reward without hours is rejected by the schema', async () => {
    const { rewardTypes } = database.models;

    await expect(rewardTypes.PARKING.create({ ...base() })).rejects.toThrow(
      /hours: Path `hours` is required/,
    );
    await expect(rewardTypes.PARKING.create({ ...base(), hours: 0 })).rejects.toThrow(
      /hours.*less than minimum allowed value \(1\)/,
    );
    await expect(rewardTypes.PARKING.create({ ...base(), hours: 1.5 })).rejects.toThrow(
      /hours must be a whole number/,
    );
    await expect(rewardTypes.PARKING.create({ ...base(), hours: 2 })).resolves.toBeDefined();
  });

  it('NFR-RW01: each discriminator requires its own fields and refuses the others', async () => {
    const { rewardTypes } = database.models;

    await expect(rewardTypes.CINEMA.create({ ...base() })).rejects.toThrow(/tickets/);
    await expect(rewardTypes.STORE_DISCOUNT.create({ ...base(), percentOff: 10 })).rejects.toThrow(
      /storeId/,
    );
    await expect(rewardTypes.PARKING.create({ ...base(), hours: 2, tickets: 1 })).rejects.toThrow(
      /tickets.*not in schema/,
    );
    await expect(database.models.rewards.countDocuments()).resolves.toBe(0);
  });

  it('NFR-RW01 NFR-RW03: the database refuses what skips the schema: no hours, or a negative stock', async () => {
    const collection = dbOf(database.models).collection<{
      _id: string;
      type?: string;
      hours?: number;
    }>('rewards');

    await expect(collection.insertOne({ ...base(), type: 'PARKING' })).rejects.toThrow(
      /Document failed validation/,
    );
    const valid = { ...base(), type: 'PARKING', hours: 2, stock: 0 };
    await collection.insertOne(valid);
    await expect(collection.updateOne({ _id: valid._id }, { $inc: { stock: -1 } })).rejects.toThrow(
      /Document failed validation/,
    );
    await expect(collection.findOne({ _id: valid._id })).resolves.toMatchObject({ stock: 0 });
  });

  it('NFR-RW01: indexes on status, type and store, and a unique voucher code', async () => {
    const names = (collection: string) => indexesOf(collection);

    await expect(names('rewards')).resolves.toEqual(
      expect.arrayContaining([
        { name: 'rewards_type', key: { type: 1, pointsCost: 1 }, unique: false },
        { name: 'rewards_store', key: { storeId: 1 }, unique: false },
        { name: 'rewards_status', key: { active: 1, pointsCost: 1 }, unique: false },
      ]),
    );
    await expect(names('redemptions')).resolves.toEqual(
      expect.arrayContaining([
        { name: 'redemptions_status', key: { status: 1, debitDeadline: 1 }, unique: false },
        {
          name: 'redemptions_idempotency_key',
          key: { customerId: 1, idempotencyKey: 1 },
          unique: true,
        },
      ]),
    );
    await expect(names('vouchers')).resolves.toEqual(
      expect.arrayContaining([
        { name: 'vouchers_code', key: { code: 1 }, unique: true },
        { name: 'vouchers_redemption', key: { redemptionId: 1 }, unique: true },
      ]),
    );
  });
});

describe('RedisRedemptionLock', () => {
  let redis: StartedRedisContainer;
  let client: Redis;
  const logger = createLogger({ service: 'rewards', level: 'silent' });
  const lock = (waitMs = 2_000, redisClient: Redis = client) =>
    new RedisRedemptionLock(redisClient, { generate: () => randomUUID() }, logger, {
      ttlMs: 5_000,
      waitMs,
      retryMs: 10,
    });

  const keyOf = (rewardId: string) => `rewards:redemption-lock:${CUSTOMER}:${rewardId}`;

  async function lockHeld(rewardId: string): Promise<void> {
    await eventually(async () => {
      await expect(client.exists(keyOf(rewardId))).resolves.toBe(1);
    });
  }

  /** How many SET commands Redis has run: a waiting request is seen by the ones it was refused. */
  async function setCalls(): Promise<number> {
    const stats = await client.info('commandstats');
    return Number(/cmdstat_set:calls=(\d+)/.exec(stats)?.[1] ?? 0);
  }

  beforeAll(async () => {
    redis = await startRedis();
    client = new Redis(redis.getConnectionUrl());
  });

  afterAll(async () => {
    client.disconnect();
    await redis.stop();
  });

  it('NFR-RW04: a second request of the customer for the reward waits for the first', async () => {
    const order: string[] = [];
    const rewardId = randomUUID();
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });

    const first = lock().run(CUSTOMER, rewardId, async () => {
      order.push('first in');
      await held;
      order.push('first out');
    });
    await lockHeld(rewardId);
    const before = await setCalls();
    const second = lock().run(CUSTOMER, rewardId, () => {
      order.push('second');
      return Promise.resolve();
    });
    await eventually(async () => {
      await expect(setCalls()).resolves.toBeGreaterThanOrEqual(before + 3);
    });
    order.push('released');
    release();
    await Promise.all([first, second]);

    expect(order).toEqual(['first in', 'released', 'first out', 'second']);
    await expect(client.keys('rewards:redemption-lock:*')).resolves.toEqual([]);
  });

  it('NFR-RW04: another customer or reward does not wait', async () => {
    const rewardId = randomUUID();
    let release!: () => void;
    const first = lock().run(
      CUSTOMER,
      rewardId,
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    await lockHeld(rewardId);

    await expect(
      lock(1).run(randomUUID(), rewardId, () => Promise.resolve('other customer')),
    ).resolves.toBe('other customer');
    await expect(
      lock(1).run(CUSTOMER, randomUUID(), () => Promise.resolve('other reward')),
    ).resolves.toBe('other reward');
    release();
    await first;
  });

  it('NFR-RW04: a request that waits longer than the wait is refused, and runs nothing', async () => {
    const rewardId = randomUUID();
    let release!: () => void;
    const first = lock().run(
      CUSTOMER,
      rewardId,
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    await lockHeld(rewardId);
    let ran = false;

    await expect(
      lock(100).run(CUSTOMER, rewardId, () => {
        ran = true;
        return Promise.resolve();
      }),
    ).rejects.toThrow(RedemptionInProgressError);
    expect(ran).toBe(false);
    release();
    await first;
  });

  it('NFR-RW04: the lock is released when the work fails', async () => {
    const rewardId = randomUUID();
    await expect(
      lock().run(CUSTOMER, rewardId, () => Promise.reject(new Error('boom'))),
    ).rejects.toThrow('boom');
    await expect(lock(1).run(CUSTOMER, rewardId, () => Promise.resolve('next'))).resolves.toBe(
      'next',
    );
  });

  it('NFR-RW04: with Redis away the work runs without the lock', async () => {
    const away = new Redis('redis://127.0.0.1:1', {
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      lazyConnect: true,
    });
    try {
      await expect(
        lock(100, away).run(CUSTOMER, randomUUID(), () => Promise.resolve('unlocked')),
      ).resolves.toBe('unlocked');
    } finally {
      away.disconnect();
    }
  });
});
