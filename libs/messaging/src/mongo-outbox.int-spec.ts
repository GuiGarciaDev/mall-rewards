import { createEnvelope, type Envelope, ValidatePurchase } from '@mall/contracts';
import { eventually, FixedClock, startMongo, startRabbitMq } from '@mall/testing';
import type { StartedMongoDBContainer } from '@testcontainers/mongodb';
import type { StartedRabbitMQContainer } from '@testcontainers/rabbitmq';
import amqp, { type GetMessage } from 'amqplib';
import { type Db, MongoClient } from 'mongodb';
import { randomUUID } from 'node:crypto';
import { AmqpConnection } from './connection';
import {
  createMongoMessagingIndexes,
  MONGO_OUTBOX_COLLECTION,
  MongoInbox,
  MongoOutbox,
  MongoOutboxRelay,
} from './mongo-outbox';
import { ConfirmPublisher } from './publisher';
import { declareTopology } from './topology';

const logger = { info: () => undefined, warn: () => undefined, error: () => undefined };
const ids = { generate: () => randomUUID() };

function envelopeFor(): Envelope {
  return createEnvelope(
    ValidatePurchase,
    { purchaseId: randomUUID() },
    { eventId: randomUUID(), occurredAt: new Date(), correlationId: 'corr-mongo' },
  );
}

const entry = (envelope: Envelope, exchange = 'test.events') => ({
  exchange,
  routingKey: 'ValidatePurchase',
  envelope,
});

interface Stored {
  _id: string;
  publishedAt: Date | null;
  leasedBy: string | null;
  leasedUntil: Date | null;
}

describe('the MongoDB outbox and inbox', () => {
  let mongo: StartedMongoDBContainer;
  let rabbit: StartedRabbitMQContainer;
  let client: MongoClient;
  let db: Db;
  let connection: AmqpConnection;
  let publisher: ConfirmPublisher;
  let queue: string;
  const clock = new FixedClock(new Date('2026-12-10T12:00:00.000Z'));
  const outbox = () => new MongoOutbox(db, clock);
  const relay = (leaseMs = 30_000) =>
    new MongoOutboxRelay(db, publisher, clock, ids, logger, {
      intervalMs: 100,
      batchSize: 10,
      leaseMs,
    });
  const stored = () =>
    db.collection<Stored>(MONGO_OUTBOX_COLLECTION).find({}).sort({ createdAt: 1 }).toArray();

  async function write(...entries: ReturnType<typeof entry>[]): Promise<void> {
    const session = client.startSession();
    try {
      await session.withTransaction(() => outbox().add(session, entries));
    } finally {
      await session.endSession();
    }
  }

  async function drain(): Promise<GetMessage[]> {
    const model = await amqp.connect(rabbit.getAmqpUrl());
    try {
      const channel = await model.createChannel();
      const messages: GetMessage[] = [];
      for (;;) {
        const message = await channel.get(queue, { noAck: true });
        if (message === false) {
          return messages;
        }
        messages.push(message);
      }
    } finally {
      await model.close();
    }
  }

  beforeAll(async () => {
    let started;
    [started, rabbit] = await Promise.all([startMongo(), startRabbitMq()]);
    mongo = started.container;
    client = await new MongoClient(started.connectionString).connect();
    db = client.db('messaging');
    await createMongoMessagingIndexes(db);
  });

  afterAll(async () => {
    await client.close();
    await Promise.all([mongo.stop(), rabbit.stop()]);
  });

  beforeEach(async () => {
    await db.collection(MONGO_OUTBOX_COLLECTION).deleteMany({});
    queue = `mongo-outbox-${randomUUID()}`;
    connection = new AmqpConnection({ url: rabbit.getAmqpUrl() }, logger);
    connection.onConnect((model) =>
      declareTopology(model, {
        exchanges: [{ name: 'test.events', type: 'topic' }],
        queues: [
          {
            name: queue,
            bindings: [{ exchange: 'test.events', routingKey: 'ValidatePurchase' }],
          },
        ],
      }),
    );
    publisher = new ConfirmPublisher(connection, 1_000);
    await connection.start();
  });

  afterEach(async () => {
    await connection.close();
  });

  it('NFR-G09: an aborted transaction leaves no message', async () => {
    const session = client.startSession();
    try {
      await expect(
        session.withTransaction(async () => {
          await outbox().add(session, [entry(envelopeFor())]);
          throw new Error('rolled back');
        }),
      ).rejects.toThrow('rolled back');
    } finally {
      await session.endSession();
    }

    await expect(stored()).resolves.toEqual([]);
  });

  it('NFR-G09: the relay publishes a committed message with its envelope and marks it', async () => {
    const envelope = envelopeFor();
    await write(entry(envelope));

    await expect(relay().relayOnce()).resolves.toBe(1);

    await expect(stored()).resolves.toEqual([
      expect.objectContaining({
        _id: envelope.eventId,
        publishedAt: clock.now(),
        leasedBy: null,
        leasedUntil: null,
      }),
    ]);
    const [message] = await eventually(async () => {
      const messages = await drain();
      expect(messages).toHaveLength(1);
      return messages;
    });
    expect(ValidatePurchase.envelope.parse(JSON.parse(String(message?.content)))).toEqual(envelope);
    expect(message?.properties).toMatchObject({
      messageId: envelope.eventId,
      type: 'ValidatePurchase',
      correlationId: 'corr-mongo',
      deliveryMode: 2,
    });
    await expect(relay().relayOnce()).resolves.toBe(0);
  });

  it('NFR-G09: publishes in the order written, across and within transactions', async () => {
    const envelopes = Array.from({ length: 5 }, () => envelopeFor());
    await write(entry(envelopes[0] as Envelope));
    clock.advanceBy(1);
    await write(...envelopes.slice(1, 4).map((envelope) => entry(envelope)));
    clock.advanceBy(1);
    await write(entry(envelopes[4] as Envelope));

    await relay().relayOnce();

    const received = await eventually(async () => {
      const messages = await drain();
      expect(messages).toHaveLength(5);
      return messages;
    });
    expect(received.map((message) => String(message.properties.messageId))).toEqual(
      envelopes.map((envelope) => envelope.eventId),
    );
  });

  it('NFR-G09: a message the broker did not confirm stays pending and free for the next batch', async () => {
    await write(entry(envelopeFor(), 'no-such-exchange'));

    await expect(relay().relayOnce()).resolves.toBe(0);

    await expect(stored()).resolves.toEqual([
      expect.objectContaining({ publishedAt: null, leasedBy: null, leasedUntil: null }),
    ]);
  });

  it('NFR-G07: a message leased by a live batch is skipped, and taken once its lease ends', async () => {
    const envelope = envelopeFor();
    await write(entry(envelope));
    await db
      .collection<Stored>(MONGO_OUTBOX_COLLECTION)
      .updateOne(
        { _id: envelope.eventId },
        { $set: { leasedBy: 'crashed', leasedUntil: new Date(clock.now().getTime() + 1_000) } },
      );

    await expect(relay().relayOnce()).resolves.toBe(0);
    clock.advanceBy(1_000);
    await expect(relay().relayOnce()).resolves.toBe(1);
    await expect(stored()).resolves.toEqual([
      expect.objectContaining({ publishedAt: clock.now(), leasedBy: null }),
    ]);
  });

  it('NFR-G07: relays running at once publish each message once', async () => {
    const envelopes = Array.from({ length: 30 }, () => envelopeFor());
    for (const envelope of envelopes) {
      await write(entry(envelope));
    }

    const relayed = await Promise.all(Array.from({ length: 4 }, () => relay().relayOnce()));

    const total = relayed.reduce((sum, count) => sum + count, 0);
    const received = await eventually(async () => {
      const messages = await drain();
      expect(messages.length).toBeGreaterThanOrEqual(total);
      return messages;
    });
    expect(new Set(received.map((message) => String(message.properties.messageId))).size).toBe(
      received.length,
    );
    expect(received).toHaveLength(total);
  });

  it('NFR-G07: a message is claimed once per consumer, also by simultaneous transactions', async () => {
    const inbox = new MongoInbox(db, clock);
    const messageId = randomUUID();
    const claim = async (consumer = 'test') => {
      const session = client.startSession();
      try {
        return await session.withTransaction(() => inbox.claim(session, consumer, messageId));
      } finally {
        await session.endSession();
      }
    };

    const claims = await Promise.all(Array.from({ length: 5 }, () => claim()));

    expect(claims.filter(Boolean)).toHaveLength(1);
    await expect(claim()).resolves.toBe(false);
    await expect(claim('another')).resolves.toBe(true);
    await expect(inbox.isProcessed('test', messageId)).resolves.toBe(true);
    await expect(inbox.isProcessed('test', randomUUID())).resolves.toBe(false);
  });

  it('keeps published messages a week, through a TTL index on what was published', async () => {
    const indexes = await db.collection(MONGO_OUTBOX_COLLECTION).indexes();

    expect(indexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'outbox_published_ttl',
          key: { publishedAt: 1 },
          expireAfterSeconds: 7 * 24 * 60 * 60,
          partialFilterExpression: { publishedAt: { $type: 'date' } },
        }),
      ]),
    );
  });
});
