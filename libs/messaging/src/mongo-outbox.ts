import type { Envelope } from '@mall/contracts';
import type { Clock, IdGenerator } from '@mall/kernel';
import type { ClientSession, Collection, Db } from 'mongodb';
import type { ProcessedMessages } from './consumer';
import type { MessagingLogger } from './logger';
import type { OutboxEntry, OutboxStore } from './outbox';
import type { RelaySettings } from './postgres-outbox';
import type { MessagePublisher, OutgoingMessage } from './publisher';

export const MONGO_OUTBOX_COLLECTION = 'outbox_messages';
export const MONGO_INBOX_COLLECTION = 'processed_messages';

const PUBLISHED_RETENTION_SECONDS = 7 * 24 * 60 * 60;

interface OutboxDocument {
  _id: string;
  exchange: string;
  routingKey: string;
  messageType: string;
  body: string;
  headers: Record<string, string | number>;
  expirationMs: number | null;
  createdAt: Date;
  /** Order of the message among those written by the same transaction. */
  position: number;
  publishedAt: Date | null;
  /** The relay batch that holds the message, until `leasedUntil`. */
  leasedBy: string | null;
  leasedUntil: Date | null;
}

interface InboxDocument {
  _id: { consumer: string; messageId: string };
  processedAt: Date;
}

/** The indexes of the outbox and the inbox, created by the service's migration job. */
export async function createMongoMessagingIndexes(db: Db): Promise<void> {
  const outbox = db.collection<OutboxDocument>(MONGO_OUTBOX_COLLECTION);
  await outbox.createIndex(
    { publishedAt: 1, createdAt: 1, position: 1 },
    { name: 'outbox_pending' },
    undefined,
  );
  // Published messages are kept a week, to trace what was sent, and then removed by MongoDB.
  await outbox.createIndex(
    { publishedAt: 1 },
    {
      name: 'outbox_published_ttl',
      expireAfterSeconds: PUBLISHED_RETENTION_SECONDS,
      partialFilterExpression: { publishedAt: { $type: 'date' } },
    },
    undefined,
  );
  await db
    .collection<InboxDocument>(MONGO_INBOX_COLLECTION)
    .createIndex({ processedAt: 1 }, { name: 'inbox_processed_at' }, undefined);
}

/**
 * Writes messages to the outbox collection in the caller's transaction, so they exist if and only
 * if the state change that produced them was committed (NFR-G09).
 */
export class MongoOutbox implements OutboxStore<ClientSession> {
  private readonly collection: Collection<OutboxDocument>;

  constructor(
    db: Db,
    private readonly clock: Clock,
  ) {
    this.collection = db.collection<OutboxDocument>(MONGO_OUTBOX_COLLECTION);
  }

  async add(session: ClientSession, entries: readonly OutboxEntry[]): Promise<void> {
    if (entries.length === 0) {
      return;
    }
    const createdAt = this.clock.now();
    await this.collection.insertMany(
      entries.map((entry, position) => ({
        _id: entry.envelope.eventId,
        exchange: entry.exchange,
        routingKey: entry.routingKey,
        messageType: entry.envelope.eventType,
        body: JSON.stringify(entry.envelope),
        headers: { ...entry.headers },
        expirationMs: entry.expirationMs ?? null,
        createdAt,
        position,
        publishedAt: null,
        leasedBy: null,
        leasedUntil: null,
      })),
      { session },
    );
  }
}

export interface MongoRelaySettings extends RelaySettings {
  /**
   * How long a batch holds its messages. Longer than the publisher's confirmation timeout, so a
   * live batch never loses them; a crashed one frees them when it ends.
   */
  leaseMs: number;
}

/**
 * The relay of `OutboxRelay` for MongoDB, which has no `SKIP LOCKED`: a batch leases its messages
 * with a conditional update first, so instances share the work without publishing a message at the
 * same time. A crash before the mark publishes it again after the lease (at-least-once, NFR-G07).
 */
export class MongoOutboxRelay {
  private readonly collection: Collection<OutboxDocument>;
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<unknown> | undefined;
  private stopped = true;

  constructor(
    db: Db,
    private readonly publisher: MessagePublisher,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
    private readonly logger: MessagingLogger,
    private readonly settings: MongoRelaySettings,
  ) {
    this.collection = db.collection<OutboxDocument>(MONGO_OUTBOX_COLLECTION);
  }

  /** Publishes one batch; returns how many messages were confirmed and marked. */
  async relayOnce(): Promise<number> {
    const now = this.clock.now();
    const free = {
      publishedAt: null,
      $or: [{ leasedUntil: null }, { leasedUntil: { $lte: now } }],
    };
    const candidates = await this.collection
      .find(free, { projection: { _id: 1 } })
      .sort({ createdAt: 1, position: 1 })
      .limit(this.settings.batchSize)
      .toArray();
    if (candidates.length === 0) {
      return 0;
    }
    const lease = this.ids.generate();
    await this.collection.updateMany(
      { _id: { $in: candidates.map((candidate) => candidate._id) }, ...free },
      { $set: { leasedBy: lease, leasedUntil: new Date(now.getTime() + this.settings.leaseMs) } },
    );
    const leased = await this.collection
      .find({ leasedBy: lease, publishedAt: null })
      .sort({ createdAt: 1, position: 1 })
      .toArray();
    const results = await Promise.allSettled(
      leased.map((document) => this.publisher.publish(toMessage(document))),
    );
    const confirmed = leased.filter((_document, index) => results[index]?.status === 'fulfilled');
    const unconfirmed = leased.filter((_document, index) => results[index]?.status !== 'fulfilled');
    const failed = results.find((result) => result.status === 'rejected');
    if (failed !== undefined) {
      this.logger.warn(
        { pending: unconfirmed.length, err: failed.reason as unknown },
        'outbox messages not confirmed, kept pending',
      );
    }
    if (confirmed.length > 0) {
      await this.collection.updateMany(
        { _id: { $in: confirmed.map((document) => document._id) }, leasedBy: lease },
        { $set: { publishedAt: this.clock.now(), leasedBy: null, leasedUntil: null } },
      );
    }
    if (unconfirmed.length > 0) {
      await this.collection.updateMany(
        { _id: { $in: unconfirmed.map((document) => document._id) }, leasedBy: lease },
        { $set: { leasedBy: null, leasedUntil: null } },
      );
    }
    return confirmed.length;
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
      this.schedule(published >= this.settings.batchSize ? 0 : this.settings.intervalMs);
    }
  }
}

function toMessage(document: OutboxDocument): OutgoingMessage {
  const envelope = JSON.parse(document.body) as Envelope;
  return {
    exchange: document.exchange,
    routingKey: document.routingKey,
    body: Buffer.from(document.body, 'utf8'),
    messageId: document._id,
    type: document.messageType,
    correlationId: envelope.correlationId,
    headers: document.headers,
    ...(document.expirationMs === null ? {} : { expirationMs: document.expirationMs }),
  };
}

/** Records the messages a consumer handled, in the same transaction as their effect (NFR-G07). */
export class MongoInbox implements ProcessedMessages {
  private readonly collection: Collection<InboxDocument>;

  constructor(
    db: Db,
    private readonly clock: Clock,
  ) {
    this.collection = db.collection<InboxDocument>(MONGO_INBOX_COLLECTION);
  }

  async isProcessed(consumer: string, messageId: string): Promise<boolean> {
    return (
      (await this.collection.countDocuments({ _id: { consumer, messageId } }, { limit: 1 })) > 0
    );
  }

  /**
   * Inside the transaction of the effect: false when the message was already handled, and the
   * caller must then change nothing. Read first, because a duplicate key aborts a MongoDB
   * transaction; a concurrent duplicate meets a write conflict instead, and its transaction is
   * retried and then reads the claim.
   */
  async claim(session: ClientSession, consumer: string, messageId: string): Promise<boolean> {
    const _id = { consumer, messageId };
    if ((await this.collection.countDocuments({ _id }, { session, limit: 1 })) > 0) {
      return false;
    }
    await this.collection.insertOne({ _id, processedAt: this.clock.now() }, { session });
    return true;
  }
}
