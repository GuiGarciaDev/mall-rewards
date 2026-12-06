import { type Outgoing, outgoing, PointsDebited, PointsDebitRejected } from '@mall/contracts';
import type { LedgerEntry } from '../domain/ledger-entry';

/** FR-WA06 */
export function pointsDebited(entry: LedgerEntry): Outgoing {
  return outgoing(PointsDebited, {
    redemptionId: entry.origin.id,
    customerId: entry.customerId,
    points: -entry.points,
    entryId: entry.id,
    debitedAt: entry.recordedAt.toISOString(),
  });
}

/** FR-WA06 */
export function pointsDebitRejected(input: {
  redemptionId: string;
  customerId: string;
  rejectedAt: Date;
}): Outgoing {
  return outgoing(PointsDebitRejected, {
    redemptionId: input.redemptionId,
    customerId: input.customerId,
    reason: 'INSUFFICIENT_BALANCE',
    rejectedAt: input.rejectedAt.toISOString(),
  });
}
