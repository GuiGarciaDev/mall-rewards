import {
  AllSessionsRevoked,
  type Envelope,
  EVENTS_EXCHANGE,
  type PayloadOf,
  SessionRevoked,
} from '@mall/contracts';
import {
  type AmqpConnection,
  AmqpConsumer,
  type MessageHandler,
  type MessagePublisher,
  MessageProcessor,
  type MessagingLogger,
  type Topology,
} from '@mall/messaging';
import type { RecordRevocation } from '../../application/record-revocation';

export const REVOCATIONS_QUEUE = 'gateway.session-revocations';

export const REVOCATIONS_TOPOLOGY: Topology = {
  exchanges: [{ name: EVENTS_EXCHANGE, type: 'topic' }],
  queues: [
    {
      name: REVOCATIONS_QUEUE,
      bindings: [SessionRevoked, AllSessionsRevoked].map((contract) => ({
        exchange: EVENTS_EXCHANGE,
        routingKey: contract.type,
      })),
      deadLetterQueue: true,
      retryQueue: true,
    },
  ],
};

const RETRY_DELAY_MS = 5_000;

export function revocationHandler(record: RecordRevocation): MessageHandler {
  return async (envelope: Envelope) => {
    if (envelope.eventType === SessionRevoked.type) {
      const payload = envelope.payload as PayloadOf<typeof SessionRevoked>;
      await record.sessionRevoked({
        sessionId: payload.sessionId,
        revokedAt: new Date(payload.revokedAt),
      });
      return;
    }
    const payload = envelope.payload as PayloadOf<typeof AllSessionsRevoked>;
    await record.allSessionsRevoked({
      userId: payload.userId,
      revokedAt: new Date(payload.revokedAt),
    });
  };
}

/**
 * Without Redis, a revocation waits in the delay queue and is tried again until no token it could
 * apply to is still valid; only then does it go to the DLQ, where it no longer matters.
 */
export function revocationConsumer(
  connection: AmqpConnection,
  publisher: MessagePublisher,
  record: RecordRevocation,
  accessTokenTtlMs: number,
  logger: MessagingLogger,
): AmqpConsumer {
  const processor = new MessageProcessor(
    {
      queue: REVOCATIONS_QUEUE,
      accepts: [SessionRevoked, AllSessionsRevoked],
      attempts: 3,
      backoff: { baseMs: 100, maxMs: 1_000 },
      afterRetries: {
        kind: 'delay',
        delayMs: RETRY_DELAY_MS,
        maxDelays: Math.ceil(accessTokenTtlMs / RETRY_DELAY_MS),
      },
    },
    revocationHandler(record),
    publisher,
    logger,
  );
  return new AmqpConsumer(connection, REVOCATIONS_QUEUE, processor, logger);
}
