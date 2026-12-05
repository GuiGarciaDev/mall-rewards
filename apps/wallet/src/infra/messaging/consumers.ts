import {
  DebitRequested,
  type Envelope,
  type PayloadOf,
  PurchaseApproved,
  RedemptionCancelled,
  UserRegistered,
} from '@mall/contracts';
import {
  type AmqpConnection,
  AmqpConsumer,
  type MessageHandler,
  type MessagePublisher,
  MessageProcessor,
  type MessagingLogger,
  type ProcessedMessages,
} from '@mall/messaging';
import type {
  CreditPurchase,
  DebitRedemption,
  OpenWallet,
  ReverseRedemption,
} from '../../application/ledger-operations';
import { PURCHASES_QUEUE, REDEMPTIONS_QUEUE, USERS_QUEUE } from './topology';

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

/** FR-WA01. Opening a wallet is idempotent, so this consumer needs no inbox. */
export function usersConsumer(dependencies: Dependencies, open: OpenWallet): AmqpConsumer {
  return consumer(
    dependencies,
    USERS_QUEUE,
    [UserRegistered],
    async (envelope) => {
      const { userId, role } = envelope.payload as PayloadOf<typeof UserRegistered>;
      await open.execute({ userId, role });
    },
    null,
  );
}

/** FR-WA02 NFR-WA01 */
export function purchasesConsumer(
  dependencies: Dependencies,
  credit: CreditPurchase,
): AmqpConsumer {
  return consumer(
    dependencies,
    PURCHASES_QUEUE,
    [PurchaseApproved],
    async (envelope) => {
      const payload = envelope.payload as PayloadOf<typeof PurchaseApproved>;
      await credit.execute({
        purchaseId: payload.purchaseId,
        customerId: payload.customerId,
        category: payload.category,
        amountCents: payload.amountCents,
        approvedAt: new Date(payload.approvedAt),
        message: messageOf(PURCHASES_QUEUE, envelope),
      });
    },
    dependencies.processed,
  );
}

/** FR-WA06 FR-WA07 NFR-WA01 */
export function redemptionsConsumer(
  dependencies: Dependencies,
  debit: DebitRedemption,
  reverse: ReverseRedemption,
): AmqpConsumer {
  return consumer(
    dependencies,
    REDEMPTIONS_QUEUE,
    [DebitRequested, RedemptionCancelled],
    async (envelope) => {
      const message = messageOf(REDEMPTIONS_QUEUE, envelope);
      if (envelope.eventType === DebitRequested.type) {
        const payload = envelope.payload as PayloadOf<typeof DebitRequested>;
        await debit.execute({
          redemptionId: payload.redemptionId,
          customerId: payload.customerId,
          points: payload.points,
          requestedAt: new Date(payload.requestedAt),
          message,
        });
        return;
      }
      const payload = envelope.payload as PayloadOf<typeof RedemptionCancelled>;
      await reverse.execute({
        redemptionId: payload.redemptionId,
        customerId: payload.customerId,
        cancelledAt: new Date(payload.cancelledAt),
        message,
      });
    },
    dependencies.processed,
  );
}

function messageOf(queue: string, envelope: Envelope) {
  return { consumer: queue, messageId: envelope.eventId };
}
