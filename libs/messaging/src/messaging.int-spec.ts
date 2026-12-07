import { spawnSync } from 'node:child_process';
import { createEnvelope, type Envelope, outgoing, ValidatePurchase } from '@mall/contracts';
import { SystemClock } from '@mall/kernel';
import { eventually, SpanRecorder, startPostgres, startRabbitMq } from '@mall/testing';
import { SpanKind, trace } from '@opentelemetry/api';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { StartedRabbitMQContainer } from '@testcontainers/rabbitmq';
import amqp, { type ChannelModel, type GetMessage } from 'amqplib';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { AmqpConnection } from './connection';
import { AmqpConsumer } from './amqp-consumer';
import { DEAD_LETTER_REASON_HEADER, MessageProcessor } from './consumer';
import { EventOutboxWriter, type SqlClient, type TransactionRunner } from './outbox';
import {
  MESSAGING_TABLES_SQL,
  OutboxRelay,
  PostgresInbox,
  PostgresOutbox,
} from './postgres-outbox';
import { ConfirmPublisher } from './publisher';
import { declareTopology, deadLetterQueueOf, delayQueueOf, retryQueueOf } from './topology';

const logger = { info: () => undefined, warn: () => undefined, error: () => undefined };
const clock = new SystemClock();

function sqlClientOf(
  query: (text: string, values: unknown[]) => Promise<{ rows: unknown[]; rowCount: number | null }>,
): SqlClient {
  return {
    $queryRawUnsafe: async <T>(text: string, ...values: unknown[]) =>
      (await query(text, values)).rows as T,
    $executeRawUnsafe: async (text: string, ...values: unknown[]) =>
      (await query(text, values)).rowCount ?? 0,
  };
}

function transactionRunnerOf(pool: Pool): TransactionRunner {
  return async (work) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work(sqlClientOf((text, values) => client.query(text, values)));
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  };
}

function envelopeFor(purchaseId: string = randomUUID()): Envelope {
  return createEnvelope(
    ValidatePurchase,
    { purchaseId },
    {
      eventId: randomUUID(),
      occurredAt: new Date(),
      correlationId: 'corr-int',
    },
  );
}

function bodyOf(message: GetMessage | undefined): unknown {
  return JSON.parse(String(message?.content.toString()));
}

function purchaseIdOf(envelope: Envelope): string {
  return (envelope.payload as { purchaseId: string }).purchaseId;
}

/** Fails the first `failures` calls, then records the purchase as the effect. */
function failingFirst(failures: number, record: (purchaseId: string) => Promise<unknown>) {
  const state = { calls: 0 };
  const handler = async (envelope: Envelope): Promise<void> => {
    state.calls += 1;
    if (state.calls <= failures) {
      throw new Error(failures === Infinity ? 'always' : 'not yet');
    }
    await record(purchaseIdOf(envelope));
  };
  return { handler, state };
}

function docker(...args: string[]): void {
  const result = spawnSync('docker', args, { encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`docker ${args.join(' ')} failed: ${result.stderr}`);
  }
}

describe('messaging against RabbitMQ and PostgreSQL', () => {
  let rabbit: StartedRabbitMQContainer;
  let postgres: StartedPostgreSqlContainer;
  let pool: Pool;
  let connection: AmqpConnection | undefined;
  const opened = (): AmqpConnection => {
    if (connection === undefined) {
      throw new Error('connect(queue) first');
    }
    return connection;
  };
  let publisher: ConfirmPublisher;
  let transaction: TransactionRunner;
  const outbox = new PostgresOutbox(clock);

  const pending = async () =>
    (await pool.query<{ id: string }>('SELECT id FROM outbox_messages WHERE published_at IS NULL'))
      .rows;

  /** A connection of its own per call, so a paused broker never breaks the test's view of it. */
  async function inspect<T>(work: (model: ChannelModel) => Promise<T>): Promise<T> {
    const model = await amqp.connect(rabbit.getAmqpUrl());
    model.on('error', () => undefined);
    try {
      return await work(model);
    } finally {
      await model.close().catch(() => undefined);
    }
  }

  function drain(queue: string): Promise<GetMessage[]> {
    return inspect(async (model) => {
      const channel = await model.createChannel();
      const messages: GetMessage[] = [];
      for (;;) {
        const message = await channel.get(queue, { noAck: true });
        if (message === false) {
          return messages;
        }
        messages.push(message);
      }
    });
  }

  function connect(queue: string): AmqpConnection {
    connection = new AmqpConnection({ url: rabbit.getAmqpUrl(), heartbeatSeconds: 1 }, logger);
    connection.onConnect((model) =>
      declareTopology(model, {
        exchanges: [{ name: 'test.events', type: 'topic' }],
        queues: [
          {
            name: queue,
            bindings: [{ exchange: 'test.events', routingKey: 'ValidatePurchase' }],
            deadLetterQueue: true,
            delayQueue: true,
            retryQueue: true,
          },
        ],
      }),
    );
    publisher = new ConfirmPublisher(connection, 1_000);
    return connection;
  }

  beforeAll(async () => {
    [rabbit, postgres] = await Promise.all([startRabbitMq(), startPostgres()]);
    pool = new Pool({ connectionString: postgres.getConnectionUri() });
    await pool.query(MESSAGING_TABLES_SQL);
    await pool.query('CREATE TABLE effects (purchase_id uuid NOT NULL)');
    transaction = transactionRunnerOf(pool);
  });

  afterAll(async () => {
    await pool.end();
    await Promise.all([rabbit.stop(), postgres.stop()]);
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE outbox_messages, processed_messages, effects');
  });

  afterEach(async () => {
    await connection?.close();
    connection = undefined;
  });

  describe('outbox', () => {
    it('NFR-G09: a transaction that fails after writing leaves neither the effect nor the outbox row', async () => {
      const envelope = envelopeFor();

      await expect(
        transaction(async (client) => {
          await client.$executeRawUnsafe('INSERT INTO effects VALUES ($1::uuid)', randomUUID());
          await outbox.add(client, [
            { exchange: 'test.events', routingKey: 'ValidatePurchase', envelope },
          ]);
          throw new Error('forced failure after the insert');
        }),
      ).rejects.toThrow('forced failure after the insert');

      const counts = await pool.query<{ effects: string; outbox: string }>(
        'SELECT (SELECT count(*) FROM effects) AS effects, (SELECT count(*) FROM outbox_messages) AS outbox',
      );
      expect(counts.rows).toEqual([{ effects: '0', outbox: '0' }]);
    });

    it('NFR-G09: the relay publishes a committed message with its envelope and marks it published', async () => {
      const queue = `outbox-${randomUUID()}`;
      await connect(queue).start();
      const envelope = envelopeFor();
      await transaction((client) =>
        outbox.add(client, [{ exchange: 'test.events', routingKey: 'ValidatePurchase', envelope }]),
      );
      const relay = new OutboxRelay(transaction, publisher, clock, logger, {
        intervalMs: 100,
        batchSize: 10,
      });

      const relayed = await relay.relayOnce();

      expect(relayed).toBe(1);
      expect(await pending()).toEqual([]);
      const [message, ...others] = await eventually(async () => {
        const messages = await drain(queue);
        expect(messages).toHaveLength(1);
        return messages;
      });
      expect(others).toEqual([]);
      expect(bodyOf(message)).toEqual(envelope);
      expect(ValidatePurchase.envelope.parse(bodyOf(message))).toEqual(envelope);
      expect(message?.properties).toMatchObject({
        messageId: envelope.eventId,
        type: 'ValidatePurchase',
        correlationId: 'corr-int',
        deliveryMode: 2,
        contentType: 'application/json',
      });
    });

    it('NFR-G09: publishes the pending messages in the order they were written', async () => {
      const queue = `order-${randomUUID()}`;
      await connect(queue).start();
      const envelopes = Array.from({ length: 5 }, () => envelopeFor());
      for (const envelope of envelopes) {
        await transaction((client) =>
          outbox.add(client, [
            { exchange: 'test.events', routingKey: 'ValidatePurchase', envelope },
          ]),
        );
      }

      await new OutboxRelay(transaction, publisher, clock, logger, {
        intervalMs: 100,
        batchSize: 10,
      }).relayOnce();

      const received = await eventually(async () => {
        const messages = await drain(queue);
        expect(messages).toHaveLength(5);
        return messages;
      });
      expect(received.map((message) => String(message.properties.messageId))).toEqual(
        envelopes.map((envelope) => envelope.eventId),
      );
    });

    it('NFR-G09: does not mark as published a message the broker did not confirm', async () => {
      const queue = `unconfirmed-${randomUUID()}`;
      await connect(queue).start();
      await transaction((client) =>
        outbox.add(client, [
          { exchange: 'no-such-exchange', routingKey: 'x', envelope: envelopeFor() },
        ]),
      );

      const relayed = await new OutboxRelay(transaction, publisher, clock, logger, {
        intervalMs: 100,
        batchSize: 10,
      }).relayOnce();

      expect(relayed).toBe(0);
      expect(await pending()).toHaveLength(1);
    });

    it('NFR-G09: keeps the messages pending while the broker is paused and delivers them once it is back', async () => {
      const queue = `paused-${randomUUID()}`;
      await connect(queue).start();
      const relay = new OutboxRelay(transaction, publisher, clock, logger, {
        intervalMs: 200,
        batchSize: 10,
      });
      relay.start();
      const envelope = envelopeFor();

      docker('pause', rabbit.getId());
      try {
        await transaction((client) =>
          outbox.add(client, [
            { exchange: 'test.events', routingKey: 'ValidatePurchase', envelope },
          ]),
        );
        // Long enough for several relay runs, each waiting on a confirmation that never comes.
        await expect(
          eventually(
            async () => {
              expect(await pending()).toEqual([]);
            },
            { timeoutMs: 3_000 },
          ),
        ).rejects.toThrow();
      } finally {
        docker('unpause', rabbit.getId());
      }

      await eventually(
        async () => {
          expect(await pending()).toEqual([]);
        },
        { timeoutMs: 30_000 },
      );
      await relay.stop();
      const received = await eventually(async () => {
        const messages = await drain(queue);
        expect(messages.length).toBeGreaterThan(0);
        return messages;
      });
      expect(new Set(received.map((message) => String(message.properties.messageId)))).toEqual(
        new Set([envelope.eventId]),
      );
    });
  });

  describe('inbox', () => {
    it('NFR-G07: of simultaneous claims of the same message by one consumer, exactly one wins', async () => {
      const inbox = new PostgresInbox(
        sqlClientOf((text, values) => pool.query(text, values)),
        clock,
      );
      const messageId = randomUUID();

      const claims = await Promise.all(
        [1, 2, 3].map(() =>
          transaction((client) => inbox.claim(client, 'purchases.users', messageId)),
        ),
      );
      const otherConsumer = await transaction((client) =>
        inbox.claim(client, 'wallet.users', messageId),
      );

      expect(claims.filter(Boolean)).toHaveLength(1);
      expect(otherConsumer).toBe(true);
      expect(await inbox.isProcessed('purchases.users', messageId)).toBe(true);
      expect(await inbox.isProcessed('purchases.users', randomUUID())).toBe(false);
    });
  });

  describe('consumer', () => {
    function consumerOn(
      queue: string,
      effect: (envelope: Envelope) => Promise<void>,
      policy: 'dead-letter' | 'delay' = 'dead-letter',
    ) {
      const processor = new MessageProcessor(
        {
          queue,
          accepts: [ValidatePurchase],
          attempts: 3,
          backoff: { baseMs: 10, maxMs: 50 },
          afterRetries:
            policy === 'delay'
              ? { kind: 'delay', delayMs: 300, maxDelays: 2 }
              : { kind: 'dead-letter' },
        },
        effect,
        publisher,
        logger,
        inbox(),
      );
      return new AmqpConsumer(opened(), queue, processor, logger);
    }

    const inbox = () =>
      new PostgresInbox(
        sqlClientOf((text, values) => pool.query(text, values)),
        clock,
      );

    async function claimThenRecord(queue: string, envelope: Envelope): Promise<void> {
      await transaction(async (client) => {
        const first = await inbox().claim(client, queue, envelope.eventId);
        await client.$executeRawUnsafe(
          'INSERT INTO effects SELECT $1::uuid WHERE $2',
          purchaseIdOf(envelope),
          first,
        );
      });
    }

    const record = (purchaseId: string) =>
      pool.query('INSERT INTO effects VALUES ($1::uuid)', [purchaseId]);

    async function effects(): Promise<string[]> {
      return (
        await pool.query<{ purchase_id: string }>('SELECT purchase_id FROM effects')
      ).rows.map((row) => row.purchase_id);
    }

    function send(queue: string, body: unknown, expirationMs?: number): Promise<void> {
      return inspect(async (model) => {
        const channel = await model.createConfirmChannel();
        channel.sendToQueue(
          queue,
          Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)),
          expirationMs === undefined ? {} : { expiration: String(expirationMs) },
        );
        await channel.waitForConfirms();
      });
    }

    it('NFR-G07: the same message delivered twice produces a single effect', async () => {
      const queue = `idempotent-${randomUUID()}`;
      connect(queue);
      consumerOn(queue, (envelope) => claimThenRecord(queue, envelope));
      await opened().start();
      const envelope = envelopeFor();

      await Promise.all([send(queue, envelope), send(queue, envelope)]);

      await eventually(async () => {
        expect(await drain(queue)).toEqual([]);
        const processed = await pool.query('SELECT consumer, message_id FROM processed_messages');
        expect(processed.rows).toEqual([{ consumer: queue, message_id: envelope.eventId }]);
      });
      expect(await effects()).toEqual([purchaseIdOf(envelope)]);
    });

    it('NFR-G03: a message outside the schema goes to the DLQ and the next ones are still processed', async () => {
      const queue = `invalid-${randomUUID()}`;
      connect(queue);
      consumerOn(queue, failingFirst(0, record).handler);
      await opened().start();
      const valid = [envelopeFor(), envelopeFor()];

      await send(queue, { ...envelopeFor(), payload: { purchaseId: 'not-a-uuid' } });
      await send(queue, valid[0]);
      await send(queue, 'not json at all');
      await send(queue, valid[1]);

      await eventually(async () => {
        expect((await effects()).sort()).toEqual(
          valid.map((envelope) => purchaseIdOf(envelope)).sort(),
        );
      });
      const deadLettered = await eventually(async () => {
        const messages = await drain(deadLetterQueueOf(queue));
        expect(messages).toHaveLength(2);
        return messages;
      });
      expect(
        deadLettered
          .map((message) => String(message.properties.headers?.[DEAD_LETTER_REASON_HEADER]))
          .sort(),
      ).toEqual(['INVALID_MESSAGE: not JSON', 'INVALID_MESSAGE: payload.purchaseId Invalid UUID']);
    });

    it('NFR-G08: with the delay policy a failing message waits in the retry queue and comes back', async () => {
      const queue = `delayed-${randomUUID()}`;
      connect(queue);
      const { handler, state } = failingFirst(3, record);
      consumerOn(queue, handler, 'delay');
      await opened().start();
      const envelope = envelopeFor();

      await send(queue, envelope);

      await eventually(async () => {
        expect(await effects()).toEqual([purchaseIdOf(envelope)]);
      });
      expect(state.calls).toBe(4);
      expect(await drain(retryQueueOf(queue))).toEqual([]);
      expect(await drain(deadLetterQueueOf(queue))).toEqual([]);
    });

    it('NFR-G08: a failing message is not held behind a longer delay the application scheduled', async () => {
      const queue = `behind-${randomUUID()}`;
      connect(queue);
      const { handler } = failingFirst(3, record);
      consumerOn(queue, handler, 'delay');
      await opened().start();
      const scheduled = envelopeFor();
      const failing = envelopeFor();

      await send(delayQueueOf(queue), scheduled, 60_000);
      await send(queue, failing);

      await eventually(
        async () => {
          expect(await effects()).toEqual([purchaseIdOf(failing)]);
        },
        { timeoutMs: 5_000 },
      );
    });

    it('NFR-G08: with the delay policy a message that keeps failing ends in the DLQ', async () => {
      const queue = `exhausted-${randomUUID()}`;
      connect(queue);
      const { handler, state } = failingFirst(Infinity, record);
      consumerOn(queue, handler, 'delay');
      await opened().start();

      await send(queue, envelopeFor());

      const [message] = await eventually(
        async () => {
          const messages = await drain(deadLetterQueueOf(queue));
          expect(messages).toHaveLength(1);
          return messages;
        },
        { timeoutMs: 10_000 },
      );
      expect(state.calls).toBe(9);
      expect(message?.properties.headers).toMatchObject({
        'x-delay-count': 2,
        [DEAD_LETTER_REASON_HEADER]: 'retries exhausted: always',
      });
    });

    it('keeps consuming after the broker connection drops', async () => {
      const queue = `reconnect-${randomUUID()}`;
      connect(queue);
      consumerOn(queue, failingFirst(0, record).handler);
      await opened().start();
      const before = envelopeFor();
      await send(queue, before);
      await eventually(async () => {
        expect(await effects()).toHaveLength(1);
      });

      docker('pause', rabbit.getId());
      await eventually(
        () => {
          expect(opened().connected).toBe(false);
        },
        { timeoutMs: 15_000 },
      );
      docker('unpause', rabbit.getId());
      await eventually(
        () => {
          expect(opened().connected).toBe(true);
        },
        { timeoutMs: 30_000 },
      );
      const after = envelopeFor();
      await send(queue, after);

      await eventually(async () => {
        expect((await effects()).sort()).toEqual(
          [before, after].map((envelope) => purchaseIdOf(envelope)).sort(),
        );
      });
    });

    it('NFR-G16: one trace runs from the span that wrote the outbox row to the consumer handling it', async () => {
      const spans = new SpanRecorder();
      try {
        const queue = `traced-${randomUUID()}`;
        connect(queue);
        const seenByHandler: string[] = [];
        consumerOn(queue, async (envelope) => {
          seenByHandler.push(String(trace.getActiveSpan()?.spanContext().traceId));
          await record(purchaseIdOf(envelope));
        });
        await opened().start();
        const writer = new EventOutboxWriter(outbox, { generate: randomUUID }, clock);
        const purchaseId = randomUUID();

        const origin = await trace.getTracer('test').startActiveSpan('request', async (span) => {
          await transaction((client) =>
            outbox.add(
              client,
              writer
                .entriesFor([outgoing(ValidatePurchase, { purchaseId })])
                .map((entry) => ({ ...entry, exchange: 'test.events' })),
            ),
          );
          span.end();
          return span.spanContext();
        });
        await new OutboxRelay(transaction, publisher, clock, logger, {
          intervalMs: 100,
          batchSize: 10,
        }).relayOnce();

        const [published, processed] = await eventually(() => {
          expect(spans.named('test.events publish')).toHaveLength(1);
          expect(spans.named(`${queue} process`)).toHaveLength(1);
          return [spans.named('test.events publish')[0], spans.named(`${queue} process`)[0]];
        });
        expect(await effects()).toEqual([purchaseId]);
        expect(published?.spanContext().traceId).toBe(origin.traceId);
        expect(published?.parentSpanContext?.spanId).toBe(origin.spanId);
        expect(published?.kind).toBe(SpanKind.PRODUCER);
        expect(processed?.spanContext().traceId).toBe(origin.traceId);
        expect(processed?.parentSpanContext?.spanId).toBe(published?.spanContext().spanId);
        expect(processed?.kind).toBe(SpanKind.CONSUMER);
        expect(processed?.attributes).toMatchObject({
          'messaging.system': 'rabbitmq',
          'messaging.destination.name': queue,
          'mall.message_type': 'ValidatePurchase',
          'mall.disposition': 'ack',
        });
        expect(seenByHandler).toEqual([origin.traceId]);
      } finally {
        await spans.stop();
      }
    });
  });
});
