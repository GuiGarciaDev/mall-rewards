import { z } from 'zod';
import { defineMessage, utcInstant, uuid } from './envelope';

const points = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);

/** FR-RW05: asks the Wallet to debit the cost of a redemption (FR-WA06). */
export const DebitRequested = defineMessage(
  'DebitRequested',
  1,
  z.object({
    redemptionId: uuid,
    customerId: uuid,
    points,
    requestedAt: utcInstant,
  }),
);

/** FR-RW08: a redemption given up on after its points were debited; the Wallet reverses them (FR-WA07). */
export const RedemptionCancelled = defineMessage(
  'RedemptionCancelled',
  1,
  z.object({
    redemptionId: uuid,
    customerId: uuid,
    cancelledAt: utcInstant,
  }),
);
