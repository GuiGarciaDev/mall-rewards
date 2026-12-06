import { outgoing, SessionRevoked, ValidatePurchase } from '@mall/contracts';
import { runWithCorrelationId } from '@mall/logger';
import { FixedClock, SequentialIdGenerator } from '@mall/testing';
import { EventOutboxWriter, type SqlClient } from './outbox';
import { PostgresOutbox } from './postgres-outbox';

const NOW = new Date('2026-12-04T10:00:00.000Z');
const PURCHASE_ID = '3f1c8a52-6a0e-4d55-9d0b-2b1f7c2a9e11';

class RecordingSqlClient implements SqlClient {
  readonly statements: { query: string; values: unknown[] }[] = [];

  $queryRawUnsafe<T>(): Promise<T> {
    return Promise.resolve([] as T);
  }

  $executeRawUnsafe(query: string, ...values: unknown[]): Promise<number> {
    this.statements.push({ query, values });
    return Promise.resolve(1);
  }
}

function writer() {
  const clock = new FixedClock(NOW);
  return new EventOutboxWriter(new PostgresOutbox(clock), new SequentialIdGenerator(), clock);
}

describe('EventOutboxWriter', () => {
  it('NFR-G09: routes each event to the events exchange by its type, in an envelope', () => {
    const entries = runWithCorrelationId('corr-7', () =>
      writer().entriesFor([outgoing(ValidatePurchase, { purchaseId: PURCHASE_ID })]),
    );

    expect(entries).toEqual([
      {
        exchange: 'mall.events',
        routingKey: 'ValidatePurchase',
        envelope: {
          eventId: '00000000-0000-4000-8000-000000000001',
          eventType: 'ValidatePurchase',
          eventVersion: 1,
          occurredAt: NOW.toISOString(),
          correlationId: 'corr-7',
          payload: { purchaseId: PURCHASE_ID },
        },
      },
    ]);
  });

  it('NFR-G15: outside a request or message, gives the event a correlation id of its own', () => {
    const [entry] = writer().entriesFor([outgoing(ValidatePurchase, { purchaseId: PURCHASE_ID })]);

    expect(entry?.envelope).toMatchObject({
      eventId: '00000000-0000-4000-8000-000000000001',
      correlationId: '00000000-0000-4000-8000-000000000002',
    });
  });

  it('NFR-G03: refuses an event outside its contract before anything is written', async () => {
    const client = new RecordingSqlClient();
    const invalid = outgoing(SessionRevoked, {
      userId: PURCHASE_ID,
      sessionId: 'nope',
      reason: 'LOGOUT',
      revokedAt: NOW.toISOString(),
    });

    await expect(writer().add(client, [invalid])).rejects.toThrow();
    expect(client.statements).toEqual([]);
  });

  it('NFR-G09: inserts one row per event with its id, route, type, body and time', async () => {
    const client = new RecordingSqlClient();

    await runWithCorrelationId('corr-8', () =>
      writer().add(client, [outgoing(ValidatePurchase, { purchaseId: PURCHASE_ID })]),
    );

    expect(client.statements).toHaveLength(1);
    const [statement] = client.statements;
    expect(statement?.query).toMatch(/^INSERT INTO outbox_messages/);
    expect(statement?.values).toEqual([
      '00000000-0000-4000-8000-000000000001',
      'mall.events',
      'ValidatePurchase',
      'ValidatePurchase',
      JSON.stringify({
        eventId: '00000000-0000-4000-8000-000000000001',
        eventType: 'ValidatePurchase',
        eventVersion: 1,
        occurredAt: NOW.toISOString(),
        correlationId: 'corr-8',
        payload: { purchaseId: PURCHASE_ID },
      }),
      '{}',
      null,
      NOW.toISOString(),
    ]);
  });

  it('keeps the headers and expiration of an entry', async () => {
    const client = new RecordingSqlClient();
    const [entry] = writer().entriesFor([outgoing(ValidatePurchase, { purchaseId: PURCHASE_ID })]);

    await new PostgresOutbox(new FixedClock(NOW)).add(client, [
      { ...(entry as NonNullable<typeof entry>), headers: { 'x-attempt': 2 }, expirationMs: 1_500 },
    ]);

    expect(client.statements[0]?.values.slice(5, 7)).toEqual(['{"x-attempt":2}', 1_500]);
  });
});
