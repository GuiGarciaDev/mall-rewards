import type { Clock, IdGenerator } from '@mall/kernel';
import { InsufficientBalanceError } from '../domain/errors';
import {
  adjustment,
  type LedgerEntry,
  LedgerEntryType,
  LedgerOrigin,
  purchaseCredit,
  redemptionDebit,
  redemptionReversal,
} from '../domain/ledger-entry';
import { DebitNotFoundError, IdempotencyKeyReusedError, WalletNotFoundError } from './errors';
import { pointsDebited, pointsDebitRejected } from './events';
import type {
  BalanceCache,
  EarningRuleRepository,
  Ledger,
  PostingResult,
  ProcessedMessage,
} from './ports';

/** FR-WA01: only customers earn and redeem points. */
export class OpenWallet {
  constructor(
    private readonly ledger: Ledger,
    private readonly clock: Clock,
  ) {}

  async execute(input: { userId: string; role: string }): Promise<boolean> {
    if (input.role !== 'CUSTOMER') {
      return false;
    }
    await this.ledger.open(input.userId, this.clock.now());
    return true;
  }
}

export type CreditResult = 'credited' | 'nothing-to-credit' | 'duplicate' | 'already-processed';

/** FR-WA02 FR-WA04: credits an approved purchase under the rule in force at its approval. */
export class CreditPurchase {
  constructor(
    private readonly ledger: Ledger,
    private readonly rules: EarningRuleRepository,
    private readonly cache: BalanceCache,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  async execute(input: {
    purchaseId: string;
    customerId: string;
    category: string;
    amountCents: number;
    approvedAt: Date;
    message: ProcessedMessage;
  }): Promise<CreditResult> {
    // Read outside the transaction: no rule can change what it covers at an instant already past.
    const rule = await this.rules.findInForce(input.category, input.approvedAt);
    const now = this.clock.now();
    const posting = purchaseCredit({
      id: this.ids.generate(),
      customerId: input.customerId,
      purchaseId: input.purchaseId,
      amountCents: input.amountCents,
      approvedAt: input.approvedAt,
      rule,
      now,
    });
    if (posting === null) {
      await this.ledger.open(input.customerId, now);
      return 'nothing-to-credit';
    }
    const result = await this.ledger.post(posting, {
      openWallet: true,
      processed: input.message,
    });
    return this.settle(result);
  }

  private async settle(result: PostingResult): Promise<CreditResult> {
    switch (result.status) {
      case 'posted':
        await this.cache.put(result.wallet);
        return 'credited';
      case 'duplicate':
      case 'already-processed':
        return result.status;
      default:
        throw new Error(`a credit cannot end as ${result.status}`);
    }
  }
}

export type DebitResult = 'debited' | 'rejected' | 'duplicate' | 'already-processed';

/** FR-WA06: debits a redemption, or answers that the balance is not enough. */
export class DebitRedemption {
  constructor(
    private readonly ledger: Ledger,
    private readonly cache: BalanceCache,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  async execute(input: {
    redemptionId: string;
    customerId: string;
    points: number;
    requestedAt: Date;
    message: ProcessedMessage;
  }): Promise<DebitResult> {
    const now = this.clock.now();
    const posting = redemptionDebit({
      id: this.ids.generate(),
      customerId: input.customerId,
      redemptionId: input.redemptionId,
      points: input.points,
      requestedAt: input.requestedAt,
      now,
    });
    const rejection = pointsDebitRejected({
      redemptionId: input.redemptionId,
      customerId: input.customerId,
      rejectedAt: now,
    });
    const result = await this.ledger.post(posting, {
      openWallet: false,
      processed: input.message,
      eventsFor: (outcome) => {
        switch (outcome.status) {
          case 'posted':
            return [pointsDebited(outcome.entry)];
          case 'insufficient-balance':
          case 'no-wallet':
            return [rejection];
          default:
            return [];
        }
      },
    });
    switch (result.status) {
      case 'posted':
        await this.cache.put(result.wallet);
        return 'debited';
      case 'insufficient-balance':
      case 'no-wallet':
        return 'rejected';
      default:
        return result.status;
    }
  }
}

export type ReversalResult = 'reversed' | 'duplicate' | 'already-processed';

/** FR-WA07: gives back the points of a redemption cancelled after its debit. */
export class ReverseRedemption {
  constructor(
    private readonly ledger: Ledger,
    private readonly cache: BalanceCache,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  async execute(input: {
    redemptionId: string;
    customerId: string;
    cancelledAt: Date;
    message: ProcessedMessage;
  }): Promise<ReversalResult> {
    const debit = await this.ledger.findByOrigin(LedgerEntryType.DEBIT, {
      type: LedgerOrigin.REDEMPTION,
      id: input.redemptionId,
    });
    if (debit?.customerId !== input.customerId) {
      throw new DebitNotFoundError(input.redemptionId);
    }
    const result = await this.ledger.post(
      redemptionReversal({
        id: this.ids.generate(),
        debit,
        cancelledAt: input.cancelledAt,
        now: this.clock.now(),
      }),
      { openWallet: false, processed: input.message },
    );
    switch (result.status) {
      case 'posted':
        await this.cache.put(result.wallet);
        return 'reversed';
      case 'duplicate':
      case 'already-processed':
        return result.status;
      default:
        throw new Error(`a reversal cannot end as ${result.status}`);
    }
  }
}

/** FR-WA09: a manual adjustment, once per Idempotency-Key. */
export class AdjustBalance {
  constructor(
    private readonly ledger: Ledger,
    private readonly cache: BalanceCache,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  async execute(input: {
    customerId: string;
    points: number;
    reason: string;
    actorId: string;
    idempotencyKey: string;
  }): Promise<{ entry: LedgerEntry; created: boolean }> {
    const posting = adjustment({
      id: this.ids.generate(),
      customerId: input.customerId,
      points: input.points,
      reason: input.reason,
      actorId: input.actorId,
      idempotencyKey: input.idempotencyKey,
      now: this.clock.now(),
    });
    const result = await this.ledger.post(posting, { openWallet: false });
    switch (result.status) {
      case 'posted':
        await this.cache.put(result.wallet);
        return { entry: result.entry, created: true };
      case 'duplicate':
        if (
          result.entry.customerId !== posting.customerId ||
          result.entry.points !== posting.points ||
          result.entry.reason !== posting.reason
        ) {
          throw new IdempotencyKeyReusedError();
        }
        return { entry: result.entry, created: false };
      case 'no-wallet':
        throw new WalletNotFoundError();
      case 'insufficient-balance':
        throw new InsufficientBalanceError();
      default:
        throw new Error(`an adjustment cannot end as ${result.status}`);
    }
  }
}
