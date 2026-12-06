import {
  EVENTS_EXCHANGE,
  PointsDebited,
  PointsDebitRejected,
  StoreRegistered,
  StoreUpdated,
} from '@mall/contracts';
import type { Topology } from '@mall/messaging';

/** FR-RW04 */
export const STORES_QUEUE = 'rewards.stores';
/** FR-RW06 FR-RW07 FR-RW08: the Wallet's answers to `DebitRequested`. */
export const DEBITS_QUEUE = 'rewards.debits';

export const REWARDS_TOPOLOGY: Topology = {
  exchanges: [{ name: EVENTS_EXCHANGE, type: 'topic' }],
  queues: [
    {
      name: STORES_QUEUE,
      bindings: [
        { exchange: EVENTS_EXCHANGE, routingKey: StoreRegistered.type },
        { exchange: EVENTS_EXCHANGE, routingKey: StoreUpdated.type },
      ],
      deadLetterQueue: true,
      retryQueue: true,
    },
    {
      name: DEBITS_QUEUE,
      bindings: [
        { exchange: EVENTS_EXCHANGE, routingKey: PointsDebited.type },
        { exchange: EVENTS_EXCHANGE, routingKey: PointsDebitRejected.type },
      ],
      deadLetterQueue: true,
      retryQueue: true,
    },
  ],
};
