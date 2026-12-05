import {
  DebitRequested,
  EVENTS_EXCHANGE,
  PurchaseApproved,
  RedemptionCancelled,
  UserRegistered,
} from '@mall/contracts';
import type { Topology } from '@mall/messaging';

/** FR-WA01 */
export const USERS_QUEUE = 'wallet.users';
/** FR-WA02 */
export const PURCHASES_QUEUE = 'wallet.purchases';
/** FR-WA06 FR-WA07: one queue, so a redemption's debit and its cancellation share an order. */
export const REDEMPTIONS_QUEUE = 'wallet.redemptions';

export const WALLET_TOPOLOGY: Topology = {
  exchanges: [{ name: EVENTS_EXCHANGE, type: 'topic' }],
  queues: [
    {
      name: USERS_QUEUE,
      bindings: [{ exchange: EVENTS_EXCHANGE, routingKey: UserRegistered.type }],
      deadLetterQueue: true,
      retryQueue: true,
    },
    {
      name: PURCHASES_QUEUE,
      bindings: [{ exchange: EVENTS_EXCHANGE, routingKey: PurchaseApproved.type }],
      deadLetterQueue: true,
      retryQueue: true,
    },
    {
      name: REDEMPTIONS_QUEUE,
      bindings: [
        { exchange: EVENTS_EXCHANGE, routingKey: DebitRequested.type },
        { exchange: EVENTS_EXCHANGE, routingKey: RedemptionCancelled.type },
      ],
      deadLetterQueue: true,
      retryQueue: true,
    },
  ],
};
