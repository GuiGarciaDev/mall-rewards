import { createEnvelope, type Envelope, EVENTS_EXCHANGE, type Outgoing } from '@mall/contracts';
import type { Clock, IdGenerator } from '@mall/kernel';
import { currentCorrelationId } from '@mall/logger';
import { traceHeaders } from './trace-context';

/**
 * The raw SQL a Prisma client, or a Prisma transaction, runs. The values are bound as parameters,
 * never concatenated: "unsafe" in Prisma's name only means the query is not a tagged template.
 */
export interface SqlClient {
  $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): Promise<T>;
  $executeRawUnsafe(query: string, ...values: unknown[]): Promise<number>;
}

export type TransactionRunner = <T>(work: (client: SqlClient) => Promise<T>) => Promise<T>;

export interface OutboxEntry {
  exchange: string;
  routingKey: string;
  envelope: Envelope;
  headers?: Readonly<Record<string, string | number>>;
  expirationMs?: number;
}

/** Where the entries are written, inside a transaction of the client's kind. */
export interface OutboxStore<Client> {
  add(client: Client, entries: readonly OutboxEntry[]): Promise<void>;
}

/**
 * Turns integration events into outbox entries for the events exchange, routed by type, with a new
 * event id, the clock's time, and the correlation id and trace context of the request or message
 * being handled.
 */
export class EventOutboxWriter<Client = SqlClient> {
  constructor(
    private readonly outbox: OutboxStore<Client>,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  entriesFor(events: readonly Outgoing[]): OutboxEntry[] {
    const headers = traceHeaders();
    return events.map((event) => ({
      exchange: EVENTS_EXCHANGE,
      routingKey: event.contract.type,
      envelope: this.envelopeOf(event),
      ...(Object.keys(headers).length === 0 ? {} : { headers }),
    }));
  }

  envelopeOf(event: Outgoing): Envelope {
    return createEnvelope(event.contract, event.payload, {
      eventId: this.ids.generate(),
      occurredAt: this.clock.now(),
      correlationId: currentCorrelationId() ?? this.ids.generate(),
    });
  }

  async add(client: Client, events: readonly Outgoing[]): Promise<void> {
    await this.outbox.add(client, this.entriesFor(events));
  }
}
