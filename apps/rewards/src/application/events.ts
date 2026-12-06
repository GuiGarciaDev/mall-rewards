import { DebitRequested, type Outgoing, outgoing, RedemptionCancelled } from '@mall/contracts';
import type { Redemption } from '../domain/redemption';

/** FR-RW05 */
export function debitRequested(redemption: Redemption, requestedAt: Date): Outgoing {
  return outgoing(DebitRequested, {
    redemptionId: redemption.id,
    customerId: redemption.customerId,
    points: redemption.reward.pointsCost,
    requestedAt: requestedAt.toISOString(),
  });
}

/** FR-RW08 */
export function redemptionCancelled(redemption: Redemption, cancelledAt: Date): Outgoing {
  return outgoing(RedemptionCancelled, {
    redemptionId: redemption.id,
    customerId: redemption.customerId,
    cancelledAt: cancelledAt.toISOString(),
  });
}
