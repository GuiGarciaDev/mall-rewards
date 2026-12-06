import type { Envelope } from '@mall/contracts';
import type { Clock } from '@mall/kernel';
import type { MessagingLogger } from './logger';
import type { OutboxEntry, OutboxStore, SqlClient, TransactionRunner } from './outbox';
import type { MessagePublisher, OutgoingMessage } from './publisher';

/**
 * The tables every service with an outbox or an inbox creates in its own migrations, identical to
 * this so the queries below work on all of them.
 */
export const MESSAGING_TABLES_SQL = `
CREATE TABLE "outbox_messages" (
    "id" UUID NOT NULL,
    "sequence" BIGSERIAL NOT NULL,
    "exchange" VARCHAR(255) NOT NULL,
    "routing_key" VARCHAR(255) NOT NULL,
    "message_type" VARCHAR(100) NOT NULL,
    "body" JSONB NOT NULL,
    "headers" JSONB NOT NULL DEFAULT '{}',
    "expiration_ms" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "published_at" TIMESTAMPTZ(3),
    CONSTRAINT "outbox_messages_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "outbox_messages_published_at_sequence_idx" ON "outbox_messages"("published_at", "sequence");
CREATE TABLE "processed_messages" (
    "consumer" VARCHAR(255) NOT NULL,
    "message_id" UUID NOT NULL,
    "processed_at" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "processed_messages_pkey" PRIMARY KEY ("consumer","message_id")
);
`;

/**
 * Writes messages to the outbox table in the caller's transaction, so they exist if and only if the
 * state change that produced them was committed (NFR-G09).
 */
export class PostgresOutbox implements OutboxStore<SqlClient> {
  constructor(private readonly clock: Clock) {}

  async add(client: SqlClient, entries: readonly OutboxEntry[]): Promise<void> {
    const createdAt = this.clock.now().toISOString();
    for (const entry of entries) {
      await client.$executeRawUnsafe(
        `INSERT INTO outbox_messages
           (id, exchange, routing_key, message_type, body, headers, expiration_ms, created_at)
         VALUES ($1::uuid, $2, $3, $4, $5::jsonb, $6::jsonb, $7, $8::timestamptz)`,
        entry.envelope.eventId,
        entry.exchange,
        entry.routingKey,
        entry.envelope.eventType,
        JSON.stringify(entry.envelope),
        JSON.stringify(entry.headers ?? {}),
        entry.expirationMs ?? null,
        createdAt,
      );
    }
  }
}

interface OutboxRow {
  id: string;
  exchange: string;
  routing_key: string;
  message_type: string;
  body: string;
  headers: string;
  expiration_ms: number | null;
}

export interface RelaySettings {
  /** NFR-PU05: how often the relay looks for pending messages. */
  intervalMs: number;
  batchSize: number;
}

/**
 * Publishes the pending outbox rows and marks as published only the ones the broker confirmed. The
 * rows are locked with SKIP LOCKED for the batch, so several instances share the work without
 * publishing the same row at once; a crash before the commit publishes a row again later, which the
 * consumers' idempotency absorbs (at-least-once, NFR-G07).
 */
export class OutboxRelay {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<unknown> | undefined;
  private stopped = true;

  constructor(
    private readonly transaction: TransactionRunner,
    private readonly publisher: MessagePublisher,
    private readonly clock: Clock,
    private readonly logger: MessagingLogger,
    private readonly settings: RelaySettings,
  ) {}

  /** Publishes one batch; returns how many rows were confirmed and marked. */
  relayOnce(): Promise<number> {
    return this.transaction(async (client) => {
      const rows = await client.$queryRawUnsafe<OutboxRow[]>(
        `SELECT id::text AS id, exchange, routing_key, message_type, body::text AS body,
                headers::text AS headers, expiration_ms
           FROM outbox_messages
          WHERE published_at IS NULL
          ORDER BY sequence
          LIMIT $1
            FOR UPDATE SKIP LOCKED`,
        this.settings.batchSize,
      );
      if (rows.length === 0) {
        return 0;
      }
      const results = await Promise.allSettled(
        rows.map((row) => this.publisher.publish(toMessage(row))),
      );
      const confirmed = rows.filter((_row, index) => results[index]?.status === 'fulfilled');
      const failed = results.find((result) => result.status === 'rejected');
      if (failed !== undefined) {
        this.logger.warn(
          { pending: rows.length - confirmed.length, err: failed.reason as unknown },
          'outbox messages not confirmed, kept pending',
        );
      }
      if (confirmed.length > 0) {
        const placeholders = confirmed.map((_row, index) => `$${String(index + 2)}::uuid`);
        await client.$executeRawUnsafe(
          `UPDATE outbox_messages SET published_at = $1::timestamptz
            WHERE id IN (${placeholders.join(', ')})`,
          this.clock.now().toISOString(),
          ...confirmed.map((row) => row.id),
        );
      }
      return confirmed.length;
    });
  }

  start(): void {
    if (!this.stopped) {
      return;
    }
    this.stopped = false;
    this.schedule(0);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.running?.catch(() => undefined);
  }

  private schedule(delayMs: number): void {
    this.timer = setTimeout(() => {
      this.running = this.tick();
    }, delayMs);
    this.timer.unref();
  }

  private async tick(): Promise<void> {
    let published = 0;
    try {
      published = await this.relayOnce();
    } catch (error) {
      this.logger.warn({ err: error }, 'outbox relay failed');
    }
    if (!this.stopped) {
      // A full batch suggests more are waiting: go again at once instead of after the interval.
      this.schedule(published >= this.settings.batchSize ? 0 : this.settings.intervalMs);
    }
  }
}

function toMessage(row: OutboxRow): OutgoingMessage {
  const envelope = JSON.parse(row.body) as Envelope;
  return {
    exchange: row.exchange,
    routingKey: row.routing_key,
    body: Buffer.from(row.body, 'utf8'),
    messageId: row.id,
    type: row.message_type,
    correlationId: envelope.correlationId,
    headers: JSON.parse(row.headers) as Record<string, string | number>,
    ...(row.expiration_ms === null ? {} : { expirationMs: row.expiration_ms }),
  };
}

/** Records the messages a consumer handled, in the same transaction as their effect (NFR-G07). */
export class PostgresInbox {
  constructor(
    private readonly client: SqlClient,
    private readonly clock: Clock,
  ) {}

  async isProcessed(consumer: string, messageId: string): Promise<boolean> {
    const rows = await this.client.$queryRawUnsafe<unknown[]>(
      'SELECT 1 FROM processed_messages WHERE consumer = $1 AND message_id = $2::uuid',
      consumer,
      messageId,
    );
    return rows.length > 0;
  }

  /**
   * Inside the transaction of the effect: false when the message was already handled, and the
   * caller must then do nothing. A concurrent duplicate waits on the primary key until the first
   * commits, and then gets false.
   */
  async claim(client: SqlClient, consumer: string, messageId: string): Promise<boolean> {
    const inserted = await client.$executeRawUnsafe(
      `INSERT INTO processed_messages (consumer, message_id, processed_at)
       VALUES ($1, $2::uuid, $3::timestamptz) ON CONFLICT DO NOTHING`,
      consumer,
      messageId,
      this.clock.now().toISOString(),
    );
    return inserted === 1;
  }
}
