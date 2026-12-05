import { z } from 'zod';
import { defineMessage, utcInstant, uuid } from './envelope';

export const DEBIT_REJECTION_REASONS = ['INSUFFICIENT_BALANCE'] as const;

/** FR-WA06 */
export const PointsDebited = defineMessage(
  'PointsDebited',
  1,
  z.object({
    redemptionId: uuid,
    customerId: uuid,
    points: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    entryId: uuid,
    debitedAt: utcInstant,
  }),
);

/** FR-WA06 */
export const PointsDebitRejected = defineMessage(
  'PointsDebitRejected',
  1,
  z.object({
    redemptionId: uuid,
    customerId: uuid,
    reason: z.enum(DEBIT_REJECTION_REASONS),
    rejectedAt: utcInstant,
  }),
);
