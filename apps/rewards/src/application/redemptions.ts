import type { Clock, IdGenerator } from '@mall/kernel';
import { OutOfStockError, RewardNotAvailableError } from '../domain/errors';
import { Redemption } from '../domain/redemption';
import { Voucher } from '../domain/voucher';
import {
  ConcurrentTransitionError,
  IdempotencyKeyReusedError,
  IdempotencyKeyTakenError,
  RedemptionNotFoundError,
  RewardNotFoundError,
  UnknownRedemptionError,
  VoucherCodeTakenError,
} from './errors';
import { debitRequested, redemptionCancelled } from './events';
import type {
  Catalog,
  ProcessedMessage,
  RedemptionLock,
  RedemptionRepository,
  RewardsTransaction,
  StoreDirectory,
  Transactions,
  VoucherCodeGenerator,
} from './ports';

export interface RedemptionSettings {
  /** FR-RW08: how long a redemption waits for the Wallet's answer. */
  debitTimeoutMs: number;
}

/** FR-RW05 NFR-RW03 NFR-RW04: reserves a unit and asks the Wallet for the points, once per key. */
export class RequestRedemption {
  constructor(
    private readonly catalog: Catalog,
    private readonly stores: StoreDirectory,
    private readonly redemptions: RedemptionRepository,
    private readonly transactions: Transactions,
    private readonly lock: RedemptionLock,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
    private readonly settings: RedemptionSettings,
  ) {}

  execute(input: {
    customerId: string;
    rewardId: string;
    idempotencyKey: string;
  }): Promise<{ redemption: Redemption; created: boolean }> {
    return this.lock.run(input.customerId, input.rewardId, async () => {
      const existing = await this.replay(input);
      if (existing !== null) {
        return { redemption: existing, created: false };
      }
      const reward = await this.catalog.findById(input.rewardId);
      if (reward === null) {
        throw new RewardNotFoundError();
      }
      const now = this.clock.now();
      reward.assertRedeemable(now);
      if (
        reward.storeId !== null &&
        (await this.stores.findById(reward.storeId))?.active !== true
      ) {
        throw new RewardNotAvailableError();
      }
      const redemption = Redemption.request({
        id: this.ids.generate(),
        customerId: input.customerId,
        reward,
        idempotencyKey: input.idempotencyKey,
        now,
        timeoutMs: this.settings.debitTimeoutMs,
      });
      try {
        await this.transactions.run(async (transaction) => {
          if (!(await transaction.takeStock(reward.id, now))) {
            throw new OutOfStockError();
          }
          await transaction.addRedemption(redemption);
          await transaction.publish([debitRequested(redemption, now)]);
        });
      } catch (error) {
        // Without the lock (Redis away, or a key reused for another reward) the unique index decides.
        if (error instanceof IdempotencyKeyTakenError) {
          const winner = await this.replay(input);
          if (winner !== null) {
            return { redemption: winner, created: false };
          }
        }
        throw error;
      }
      return { redemption, created: true };
    });
  }

  private async replay(input: {
    customerId: string;
    rewardId: string;
    idempotencyKey: string;
  }): Promise<Redemption | null> {
    const existing = await this.redemptions.findByIdempotencyKey(
      input.customerId,
      input.idempotencyKey,
    );
    if (existing !== null && existing.rewardId !== input.rewardId) {
      throw new IdempotencyKeyReusedError();
    }
    return existing;
  }
}

/** The customer's own redemption, to follow the saga after the 202. */
export class GetRedemption {
  constructor(private readonly redemptions: RedemptionRepository) {}

  async execute(input: { customerId: string; redemptionId: string }): Promise<Redemption> {
    const redemption = await this.redemptions.findById(input.redemptionId);
    if (redemption?.customerId !== input.customerId) {
      throw new RedemptionNotFoundError();
    }
    return redemption;
  }
}

export type ConfirmResult = 'issued' | 'cancelled' | 'duplicate' | 'already-processed';

const CODE_ATTEMPTS = 3;

/** FR-RW06, and FR-RW08 for a debit that arrives after the timeout. */
export class ConfirmDebit {
  constructor(
    private readonly transactions: Transactions,
    private readonly codes: VoucherCodeGenerator,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  async execute(input: {
    redemptionId: string;
    customerId: string;
    message: ProcessedMessage;
  }): Promise<ConfirmResult> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.transactions.run((transaction) => this.settle(transaction, input));
      } catch (error) {
        // 60 random bits make a collision all but impossible; a fresh code settles one anyway.
        if (!(error instanceof VoucherCodeTakenError) || attempt >= CODE_ATTEMPTS) {
          throw error;
        }
      }
    }
  }

  private async settle(
    transaction: RewardsTransaction,
    input: { redemptionId: string; customerId: string; message: ProcessedMessage },
  ): Promise<ConfirmResult> {
    if (!(await transaction.claim(input.message))) {
      return 'already-processed';
    }
    const redemption = await pendingOrSettled(transaction, input);
    const now = this.clock.now();
    switch (redemption.status) {
      case 'PENDING_DEBIT': {
        const voucher = Voucher.issue({
          id: this.ids.generate(),
          code: this.codes.generate(),
          redemption,
          now,
        });
        redemption.issue(voucher.id, now);
        await saveFrom(transaction, redemption, 'PENDING_DEBIT');
        await transaction.addVoucher(voucher);
        return 'issued';
      }
      case 'FAILED':
        if (!redemption.cancelLateDebit(now)) {
          return 'duplicate';
        }
        await saveFrom(transaction, redemption, 'FAILED');
        await transaction.publish([redemptionCancelled(redemption, now)]);
        return 'cancelled';
      default:
        return 'duplicate';
    }
  }
}

export type RejectResult = 'failed' | 'already-failed' | 'already-processed';

/** FR-RW07 */
export class RejectDebit {
  constructor(
    private readonly transactions: Transactions,
    private readonly clock: Clock,
  ) {}

  execute(input: {
    redemptionId: string;
    customerId: string;
    message: ProcessedMessage;
  }): Promise<RejectResult> {
    return this.transactions.run(async (transaction) => {
      if (!(await transaction.claim(input.message))) {
        return 'already-processed';
      }
      const redemption = await pendingOrSettled(transaction, input);
      // A redemption that timed out already gave its unit back.
      if (redemption.status === 'FAILED') {
        return 'already-failed';
      }
      redemption.fail('INSUFFICIENT_BALANCE', this.clock.now());
      await saveFrom(transaction, redemption, 'PENDING_DEBIT');
      await transaction.returnStock(redemption.rewardId);
      return 'failed';
    });
  }
}

/** FR-RW08: fails the redemptions the Wallet did not answer in time and gives their units back. */
export class ExpireOverdueRedemptions {
  constructor(
    private readonly redemptions: RedemptionRepository,
    private readonly transactions: Transactions,
    private readonly clock: Clock,
  ) {}

  async execute(input: { limit: number }): Promise<number> {
    const now = this.clock.now();
    const overdue = await this.redemptions.findOverdue(now, input.limit);
    let expired = 0;
    for (const candidate of overdue) {
      const failed = await this.transactions.run(async (transaction) => {
        // Read again inside the transaction: the debit answer may have settled it meanwhile.
        const redemption = await transaction.findRedemption(candidate.id);
        if (redemption === null || !redemption.isOverdue(now)) {
          return false;
        }
        redemption.fail('TIMEOUT', now);
        await saveFrom(transaction, redemption, 'PENDING_DEBIT');
        await transaction.returnStock(redemption.rewardId);
        return true;
      });
      expired += failed ? 1 : 0;
    }
    return expired;
  }
}

async function pendingOrSettled(
  transaction: RewardsTransaction,
  input: { redemptionId: string; customerId: string },
): Promise<Redemption> {
  const redemption = await transaction.findRedemption(input.redemptionId);
  if (redemption?.customerId !== input.customerId) {
    throw new UnknownRedemptionError(input.redemptionId);
  }
  return redemption;
}

async function saveFrom(
  transaction: RewardsTransaction,
  redemption: Redemption,
  from: Redemption['status'],
): Promise<void> {
  if (!(await transaction.saveRedemption(redemption, from))) {
    throw new ConcurrentTransitionError(redemption.id);
  }
}
