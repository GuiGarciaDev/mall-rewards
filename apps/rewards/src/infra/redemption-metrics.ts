import type { Metrics } from '@mall/observability';

export type RedemptionOutcome = 'issued' | 'insufficient_balance' | 'timeout' | 'reversed';

/** How redemptions end, for the business dashboard (NFR-G17). */
export interface RedemptionOutcomes {
  record(outcome: RedemptionOutcome, count?: number): void;
}

export function redemptionOutcomes(metrics: Metrics): RedemptionOutcomes {
  const settled = metrics.counter({
    name: 'rewards_redemptions_settled_total',
    help: 'Redemptions settled, by outcome: a voucher issued, or failed for its balance or a timeout, or a late debit reversed.',
    labelNames: ['outcome'],
  });
  return {
    record: (outcome, count = 1) => {
      settled.inc({ outcome }, count);
    },
  };
}
