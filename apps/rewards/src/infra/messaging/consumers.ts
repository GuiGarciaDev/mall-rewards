import {
  type Envelope,
  type PayloadOf,
  PointsDebited,
  PointsDebitRejected,
  StoreRegistered,
  StoreUpdated,
} from '@mall/contracts';
import {
  type AmqpConnection,
  AmqpConsumer,
  type MessageHandler,
  type MessagePublisher,
  MessageProcessor,
  type MessagingLogger,
  type ProcessedMessages,
  UnprocessableMessageError,
} from '@mall/messaging';
import { UnknownRedemptionError } from '../../application/errors';
import type { ConfirmDebit, RejectDebit } from '../../application/redemptions';
import type { SyncStore } from '../../application/stores';
import { UnexpectedSagaMessageError } from '../../domain/errors';
import { DEBITS_QUEUE, STORES_QUEUE } from './topology';
import type { RedemptionOutcomes } from '../redemption-metrics';

const IMMEDIATE_ATTEMPTS = 3;
const BACKOFF = { baseMs: 200, maxMs: 2_000 };
const FAILURE_DELAY_MS = 5_000;

export interface ConsumerSettings {
  /** How long a message that keeps failing is retried before its DLQ. */
  retryWindowMs: number;
}

interface Dependencies {
  connection: AmqpConnection;
  publisher: MessagePublisher;
  processed: ProcessedMessages;
  logger: MessagingLogger;
  settings: ConsumerSettings;
}

function consumer(
  dependencies: Dependencies,
  queue: string,
  accepts: ConstructorParameters<typeof MessageProcessor>[0]['accepts'],
  handler: MessageHandler,
  processed: ProcessedMessages | null,
): AmqpConsumer {
  const processor = new MessageProcessor(
    {
      queue,
      accepts,
      attempts: IMMEDIATE_ATTEMPTS,
      backoff: BACKOFF,
      afterRetries: {
        kind: 'delay',
        delayMs: FAILURE_DELAY_MS,
        maxDelays: Math.max(1, Math.ceil(dependencies.settings.retryWindowMs / FAILURE_DELAY_MS)),
      },
    },
    handler,
    dependencies.publisher,
    dependencies.logger,
    processed,
  );
  return new AmqpConsumer(dependencies.connection, queue, processor, dependencies.logger);
}

/** FR-RW04. A copy is kept by revision, so this consumer needs no inbox. */
export function storesConsumer(dependencies: Dependencies, sync: SyncStore): AmqpConsumer {
  return consumer(
    dependencies,
    STORES_QUEUE,
    [StoreRegistered, StoreUpdated],
    async (envelope) => {
      const payload = envelope.payload as PayloadOf<typeof StoreRegistered>;
      await sync.execute({
        storeId: payload.storeId,
        name: payload.name,
        category: payload.category,
        active: payload.active,
        revision: payload.revision,
      });
    },
    null,
  );
}

/** FR-RW06 FR-RW07 FR-RW08 NFR-G07 */
export function debitsConsumer(
  dependencies: Dependencies,
  confirm: ConfirmDebit,
  reject: RejectDebit,
  outcomes: RedemptionOutcomes,
): AmqpConsumer {
  return consumer(
    dependencies,
    DEBITS_QUEUE,
    [PointsDebited, PointsDebitRejected],
    async (envelope) => {
      const payload = envelope.payload as PayloadOf<typeof PointsDebited>;
      const input = {
        redemptionId: payload.redemptionId,
        customerId: payload.customerId,
        message: messageOf(envelope),
      };
      try {
        if (envelope.eventType === PointsDebited.type) {
          const result = await confirm.execute(input);
          if (result === 'issued' || result === 'cancelled') {
            outcomes.record(result === 'issued' ? 'issued' : 'reversed');
          }
        } else if ((await reject.execute(input)) === 'failed') {
          outcomes.record('insufficient_balance');
        }
      } catch (error) {
        // No retry changes the state the redemption is in, nor makes an unknown one appear:
        // the Wallet only answers requests this service committed.
        if (
          error instanceof UnexpectedSagaMessageError ||
          error instanceof UnknownRedemptionError
        ) {
          throw new UnprocessableMessageError(error.message);
        }
        throw error;
      }
    },
    dependencies.processed,
  );
}

function messageOf(envelope: Envelope) {
  return { consumer: DEBITS_QUEUE, messageId: envelope.eventId };
}
