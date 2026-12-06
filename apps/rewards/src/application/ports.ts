import type { Outgoing } from '@mall/contracts';
import type { Redemption, RedemptionStatus } from '../domain/redemption';
import type { FundedBy, Reward, RewardType } from '../domain/reward';
import type { StoreCopy } from '../domain/store';
import type { Voucher, VoucherStatus } from '../domain/voucher';

/** A message whose effect is this change: the change happens at most once (NFR-G07). */
export interface ProcessedMessage {
  consumer: string;
  messageId: string;
}

export interface Page<T> {
  items: T[];
  total: number;
}

export interface CatalogQuery {
  /** FR-RW03: only rewards active and inside their display period at this instant. */
  displayedAt: Date | null;
  inStockOnly: boolean;
  types: readonly RewardType[];
  storeId: string | null;
  fundedBy: FundedBy | null;
  maxPointsCost: number | null;
  excludeStoreIds: readonly string[];
  offset: number;
  limit: number;
}

/** FR-RW01 FR-RW03 */
export interface Catalog {
  add(reward: Reward): Promise<void>;
  /** Every field but the stock, which only `adjustStock` and the transactions move. */
  save(reward: Reward): Promise<void>;
  findById(id: string): Promise<Reward | null>;
  /**
   * NFR-RW03: one conditional increment. The reward as it is after it, or `null` when it would
   * leave the stock below zero or above the maximum.
   */
  adjustStock(id: string, delta: number, maxStock: number): Promise<Reward | null>;
  /** Cheapest first, then by id. */
  list(query: CatalogQuery): Promise<Page<Reward>>;
}

/** FR-RW04 */
export interface StoreDirectory {
  /** Keeps the copy only when its revision is newer than the stored one; true when it did. */
  apply(store: StoreCopy): Promise<boolean>;
  findById(storeId: string): Promise<StoreCopy | null>;
  findByIds(storeIds: readonly string[]): Promise<StoreCopy[]>;
  inactiveIds(): Promise<string[]>;
}

export interface RedemptionRepository {
  findById(id: string): Promise<Redemption | null>;
  findByIdempotencyKey(customerId: string, idempotencyKey: string): Promise<Redemption | null>;
  /** FR-RW08: pending redemptions whose deadline passed before `now`, oldest deadline first. */
  findOverdue(now: Date, limit: number): Promise<Redemption[]>;
}

export interface VoucherQuery {
  /** Evaluated at `now`: `EXPIRED` is an unused voucher past its end. */
  status: VoucherStatus | null;
  now: Date;
  offset: number;
  limit: number;
}

/** FR-RW09 FR-RW10 */
export interface VoucherRepository {
  findById(id: string): Promise<Voucher | null>;
  findByCode(code: string): Promise<Voucher | null>;
  /** Newest first. */
  listByCustomer(customerId: string, query: VoucherQuery): Promise<Page<Voucher>>;
  /** Stores the use only while the stored voucher is unused: false when another use won. */
  saveUse(voucher: Voucher): Promise<boolean>;
}

/** The writes of the saga, all or nothing, with the events they publish (NFR-G09). */
export interface RewardsTransaction {
  /** NFR-G07: false when the message was already handled, and the work must change nothing. */
  claim(message: ProcessedMessage): Promise<boolean>;
  /** NFR-RW03: one unit, only while the reward is displayed at `now` and has stock. */
  takeStock(rewardId: string, now: Date): Promise<boolean>;
  returnStock(rewardId: string): Promise<void>;
  /** Throws `IdempotencyKeyTakenError` when the customer already used the key. */
  addRedemption(redemption: Redemption): Promise<void>;
  findRedemption(id: string): Promise<Redemption | null>;
  /** Stores the redemption only while its stored status is `from`: false when another won. */
  saveRedemption(redemption: Redemption, from: RedemptionStatus): Promise<boolean>;
  /** Throws `VoucherCodeTakenError` when another voucher has the code. */
  addVoucher(voucher: Voucher): Promise<void>;
  publish(events: readonly Outgoing[]): Promise<void>;
}

export interface Transactions {
  /** Commits what `work` did if it resolves; discards all of it if it throws. */
  run<T>(work: (transaction: RewardsTransaction) => Promise<T>): Promise<T>;
}

/** NFR-RW04 */
export interface RedemptionLock {
  /**
   * Runs `work` holding the lock of the customer and the reward. Throws
   * `RedemptionInProgressError` when another request holds it for longer than the wait.
   */
  run<T>(customerId: string, rewardId: string, work: () => Promise<T>): Promise<T>;
}

/** NFR-RW05 */
export interface VoucherCodeGenerator {
  generate(): string;
}
