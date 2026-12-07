import { type PayloadOf, UserRegistered, ValidatePurchase } from '@mall/contracts';
import {
  type AmqpConnection,
  AmqpConsumer,
  type MessagePublisher,
  MessageProcessor,
  type MessagingLogger,
  type ProcessedMessages,
} from '@mall/messaging';
import type { RecordCustomer } from '../../application/operations';
import type { ValidateSubmission, ValidationSettings } from '../../application/validation';
import type { ValidationOutcomes } from '../validation-metrics';
import { CUSTOMERS_QUEUE, VALIDATION_QUEUE } from './topology';

const IMMEDIATE_ATTEMPTS = 3;
const BACKOFF = { baseMs: 200, maxMs: 2_000 };
/**
 * Short and unrelated to the SEFAZ retry interval: the usual cause is a customer who submits right
 * after registering, before UserRegistered reaches this service, and must not wait 15 minutes.
 */
const FAILURE_DELAY_MS = 5_000;

function failureDelays(windowMs: number) {
  return {
    kind: 'delay' as const,
    delayMs: FAILURE_DELAY_MS,
    maxDelays: Math.ceil(windowMs / FAILURE_DELAY_MS),
  };
}

/**
 * FR-PU04. A failure no retry fixed at once (the customer copy not here yet, the database away)
 * waits in the retry queue and is tried again for as long as the validation window.
 */
export function validationConsumer(
  connection: AmqpConnection,
  publisher: MessagePublisher,
  validate: ValidateSubmission,
  processed: ProcessedMessages,
  settings: ValidationSettings & { retryWindowMs: number },
  logger: MessagingLogger,
  outcomes: ValidationOutcomes = () => undefined,
): AmqpConsumer {
  const processor = new MessageProcessor(
    {
      queue: VALIDATION_QUEUE,
      accepts: [ValidatePurchase],
      attempts: IMMEDIATE_ATTEMPTS,
      backoff: BACKOFF,
      afterRetries: failureDelays(settings.retryWindowMs),
    },
    async (envelope) => {
      const { purchaseId } = envelope.payload as PayloadOf<typeof ValidatePurchase>;
      outcomes(
        await validate.execute({
          purchaseId,
          message: { consumer: VALIDATION_QUEUE, messageId: envelope.eventId },
        }),
      );
    },
    publisher,
    logger,
    processed,
  );
  return new AmqpConsumer(connection, VALIDATION_QUEUE, processor, logger);
}

/** FR-ID12. Recording a customer is idempotent, so this consumer needs no inbox. */
export function customersConsumer(
  connection: AmqpConnection,
  publisher: MessagePublisher,
  record: RecordCustomer,
  settings: { retryWindowMs: number },
  logger: MessagingLogger,
): AmqpConsumer {
  const processor = new MessageProcessor(
    {
      queue: CUSTOMERS_QUEUE,
      accepts: [UserRegistered],
      attempts: IMMEDIATE_ATTEMPTS,
      backoff: BACKOFF,
      afterRetries: failureDelays(settings.retryWindowMs),
    },
    async (envelope) => {
      const { userId, cpf } = envelope.payload as PayloadOf<typeof UserRegistered>;
      await record.execute({ id: userId, cpf });
    },
    publisher,
    logger,
  );
  return new AmqpConsumer(connection, CUSTOMERS_QUEUE, processor, logger);
}
