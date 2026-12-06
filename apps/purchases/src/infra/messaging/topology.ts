import { EVENTS_EXCHANGE, UserRegistered, ValidatePurchase } from '@mall/contracts';
import type { Topology } from '@mall/messaging';

/**
 * FR-PU04: the validation worker's queue, with its delay queue for the SEFAZ retries (FR-PU08), its
 * retry queue for failures of the worker itself and its DLQ (FR-PU15).
 */
export const VALIDATION_QUEUE = 'purchases.validation';

/** FR-ID12: the users Identity registers, for the CPF the validation compares. */
export const CUSTOMERS_QUEUE = 'purchases.customers';

export const PURCHASES_TOPOLOGY: Topology = {
  exchanges: [{ name: EVENTS_EXCHANGE, type: 'topic' }],
  queues: [
    {
      name: VALIDATION_QUEUE,
      bindings: [{ exchange: EVENTS_EXCHANGE, routingKey: ValidatePurchase.type }],
      deadLetterQueue: true,
      delayQueue: true,
      retryQueue: true,
    },
    {
      name: CUSTOMERS_QUEUE,
      bindings: [{ exchange: EVENTS_EXCHANGE, routingKey: UserRegistered.type }],
      deadLetterQueue: true,
      retryQueue: true,
    },
  ],
};
