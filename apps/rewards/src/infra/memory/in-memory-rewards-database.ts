import type { Outgoing } from '@mall/contracts';
import {
  IdempotencyKeyTakenError,
  RedemptionInProgressError,
  VoucherCodeTakenError,
} from '../../application/errors';
import type {
  Catalog,
  CatalogQuery,
  Page,
  ProcessedMessage,
  RedemptionLock,
  RedemptionRepository,
  RewardsTransaction,
  StoreDirectory,
  Transactions,
  VoucherQuery,
  VoucherRepository,
} from '../../application/ports';
import { Redemption, type RedemptionProps, type RedemptionStatus } from '../../domain/redemption';
import { Reward, type RewardProps } from '../../domain/reward';
import { isNewerThan, type StoreCopy } from '../../domain/store';
import { Voucher, type VoucherProps } from '../../domain/voucher';

interface State {
  rewards: Map<string, RewardProps>;
  stores: Map<string, StoreCopy>;
  redemptions: Map<string, RedemptionProps>;
  vouchers: Map<string, VoucherProps>;
  processed: Set<string>;
}

/**
 * The collections of Rewards in memory, for unit tests. Transactions run one at a time and work on
 * a copy of the state that replaces it only when they succeed, as a database's would.
 */
export class InMemoryRewardsDatabase {
  state: State = {
    rewards: new Map(),
    stores: new Map(),
    redemptions: new Map(),
    vouchers: new Map(),
    processed: new Set(),
  };

  /** The events committed by transactions, in order. */
  readonly published: Outgoing[] = [];

  private queue: Promise<unknown> = Promise.resolve();

  serialize<T>(work: () => Promise<T>): Promise<T> {
    const result = this.queue.then(work);
    this.queue = result.catch(() => undefined);
    return result;
  }
}

export class InMemoryCatalog implements Catalog {
  constructor(private readonly database: InMemoryRewardsDatabase) {}

  add(reward: Reward): Promise<void> {
    this.database.state.rewards.set(reward.id, reward.toProps());
    return Promise.resolve();
  }

  save(reward: Reward): Promise<void> {
    const stored = this.database.state.rewards.get(reward.id);
    if (stored !== undefined) {
      this.database.state.rewards.set(reward.id, { ...reward.toProps(), stock: stored.stock });
    }
    return Promise.resolve();
  }

  findById(id: string): Promise<Reward | null> {
    const props = this.database.state.rewards.get(id);
    return Promise.resolve(props === undefined ? null : Reward.restore(structuredClone(props)));
  }

  adjustStock(id: string, delta: number, maxStock: number): Promise<Reward | null> {
    const props = this.database.state.rewards.get(id);
    const stock = (props?.stock ?? 0) + delta;
    if (props === undefined || stock < 0 || stock > maxStock) {
      return Promise.resolve(null);
    }
    props.stock = stock;
    return Promise.resolve(Reward.restore(structuredClone(props)));
  }

  list(query: CatalogQuery): Promise<Page<Reward>> {
    const excluded = new Set(query.excludeStoreIds);
    const matching = [...this.database.state.rewards.values()]
      .map((props) => Reward.restore(structuredClone(props)))
      .filter(
        (reward) =>
          (query.displayedAt === null || reward.isDisplayedAt(query.displayedAt)) &&
          (!query.inStockOnly || reward.stock > 0) &&
          (query.types.length === 0 || query.types.includes(reward.type)) &&
          (query.storeId === null || reward.storeId === query.storeId) &&
          (query.fundedBy === null || reward.toProps().fundedBy === query.fundedBy) &&
          (query.maxPointsCost === null || reward.pointsCost <= query.maxPointsCost) &&
          (reward.storeId === null || !excluded.has(reward.storeId)),
      )
      .sort((a, b) => a.pointsCost - b.pointsCost || a.id.localeCompare(b.id));
    return Promise.resolve({
      items: matching.slice(query.offset, query.offset + query.limit),
      total: matching.length,
    });
  }
}

export class InMemoryStoreDirectory implements StoreDirectory {
  constructor(private readonly database: InMemoryRewardsDatabase) {}

  apply(store: StoreCopy): Promise<boolean> {
    const current = this.database.state.stores.get(store.storeId) ?? null;
    if (!isNewerThan(store, current)) {
      return Promise.resolve(false);
    }
    this.database.state.stores.set(store.storeId, { ...store });
    return Promise.resolve(true);
  }

  findById(storeId: string): Promise<StoreCopy | null> {
    const store = this.database.state.stores.get(storeId);
    return Promise.resolve(store === undefined ? null : { ...store });
  }

  findByIds(storeIds: readonly string[]): Promise<StoreCopy[]> {
    return Promise.resolve(
      storeIds.flatMap((storeId) => {
        const store = this.database.state.stores.get(storeId);
        return store === undefined ? [] : [{ ...store }];
      }),
    );
  }

  inactiveIds(): Promise<string[]> {
    return Promise.resolve(
      [...this.database.state.stores.values()]
        .filter((store) => !store.active)
        .map((store) => store.storeId),
    );
  }
}

export class InMemoryRedemptions implements RedemptionRepository {
  constructor(private readonly database: InMemoryRewardsDatabase) {}

  findById(id: string): Promise<Redemption | null> {
    return Promise.resolve(redemptionOf(this.database.state.redemptions.get(id)));
  }

  findByIdempotencyKey(customerId: string, idempotencyKey: string): Promise<Redemption | null> {
    return Promise.resolve(
      redemptionOf(
        [...this.database.state.redemptions.values()].find(
          (props) => props.customerId === customerId && props.idempotencyKey === idempotencyKey,
        ),
      ),
    );
  }

  findOverdue(now: Date, limit: number): Promise<Redemption[]> {
    return Promise.resolve(
      [...this.database.state.redemptions.values()]
        .filter(
          (props) =>
            props.status === 'PENDING_DEBIT' && props.debitDeadline.getTime() < now.getTime(),
        )
        .sort((a, b) => a.debitDeadline.getTime() - b.debitDeadline.getTime())
        .slice(0, limit)
        .map((props) => Redemption.restore(structuredClone(props))),
    );
  }
}

export class InMemoryVouchers implements VoucherRepository {
  constructor(private readonly database: InMemoryRewardsDatabase) {}

  findById(id: string): Promise<Voucher | null> {
    return Promise.resolve(voucherOf(this.database.state.vouchers.get(id)));
  }

  findByCode(code: string): Promise<Voucher | null> {
    return Promise.resolve(
      voucherOf([...this.database.state.vouchers.values()].find((props) => props.code === code)),
    );
  }

  listByCustomer(customerId: string, query: VoucherQuery): Promise<Page<Voucher>> {
    const matching = [...this.database.state.vouchers.values()]
      .map((props) => Voucher.restore(structuredClone(props)))
      .filter(
        (voucher) =>
          voucher.customerId === customerId &&
          (query.status === null || voucher.statusAt(query.now) === query.status),
      )
      .sort(
        (a, b) =>
          b.toProps().issuedAt.getTime() - a.toProps().issuedAt.getTime() ||
          b.id.localeCompare(a.id),
      );
    return Promise.resolve({
      items: matching.slice(query.offset, query.offset + query.limit),
      total: matching.length,
    });
  }

  saveUse(voucher: Voucher): Promise<boolean> {
    const stored = this.database.state.vouchers.get(voucher.id);
    if (stored === undefined || stored.usedAt !== null) {
      return Promise.resolve(false);
    }
    this.database.state.vouchers.set(voucher.id, voucher.toProps());
    return Promise.resolve(true);
  }
}

export class InMemoryTransactions implements Transactions {
  constructor(private readonly database: InMemoryRewardsDatabase) {}

  run<T>(work: (transaction: RewardsTransaction) => Promise<T>): Promise<T> {
    return this.database.serialize(async () => {
      const draft = structuredClone(this.database.state);
      const events: Outgoing[] = [];
      const result = await work(new InMemoryTransaction(draft, events));
      this.database.state = draft;
      this.database.published.push(...events);
      return result;
    });
  }
}

class InMemoryTransaction implements RewardsTransaction {
  constructor(
    private readonly state: State,
    private readonly events: Outgoing[],
  ) {}

  claim(message: ProcessedMessage): Promise<boolean> {
    const key = `${message.consumer}/${message.messageId}`;
    if (this.state.processed.has(key)) {
      return Promise.resolve(false);
    }
    this.state.processed.add(key);
    return Promise.resolve(true);
  }

  takeStock(rewardId: string, now: Date): Promise<boolean> {
    const props = this.state.rewards.get(rewardId);
    if (props === undefined || props.stock <= 0 || !Reward.restore(props).isDisplayedAt(now)) {
      return Promise.resolve(false);
    }
    props.stock -= 1;
    return Promise.resolve(true);
  }

  returnStock(rewardId: string): Promise<void> {
    const props = this.state.rewards.get(rewardId);
    if (props !== undefined) {
      props.stock += 1;
    }
    return Promise.resolve();
  }

  addRedemption(redemption: Redemption): Promise<void> {
    const props = redemption.toProps();
    const taken = [...this.state.redemptions.values()].some(
      (stored) =>
        stored.customerId === props.customerId && stored.idempotencyKey === props.idempotencyKey,
    );
    if (taken) {
      return Promise.reject(new IdempotencyKeyTakenError());
    }
    this.state.redemptions.set(props.id, props);
    return Promise.resolve();
  }

  findRedemption(id: string): Promise<Redemption | null> {
    return Promise.resolve(redemptionOf(this.state.redemptions.get(id)));
  }

  saveRedemption(redemption: Redemption, from: RedemptionStatus): Promise<boolean> {
    if (this.state.redemptions.get(redemption.id)?.status !== from) {
      return Promise.resolve(false);
    }
    this.state.redemptions.set(redemption.id, redemption.toProps());
    return Promise.resolve(true);
  }

  addVoucher(voucher: Voucher): Promise<void> {
    const props = voucher.toProps();
    if ([...this.state.vouchers.values()].some((stored) => stored.code === props.code)) {
      return Promise.reject(new VoucherCodeTakenError());
    }
    this.state.vouchers.set(props.id, props);
    return Promise.resolve();
  }

  publish(events: readonly Outgoing[]): Promise<void> {
    this.events.push(...events);
    return Promise.resolve();
  }
}

/** One request at a time per customer and reward; `busy` holds a lock as another request would. */
export class InMemoryRedemptionLock implements RedemptionLock {
  private readonly held = new Map<string, Promise<unknown>>();
  readonly busy = new Set<string>();

  run<T>(customerId: string, rewardId: string, work: () => Promise<T>): Promise<T> {
    const key = `${customerId}:${rewardId}`;
    if (this.busy.has(key)) {
      return Promise.reject(new RedemptionInProgressError());
    }
    const result = (this.held.get(key) ?? Promise.resolve()).then(work);
    this.held.set(
      key,
      result.catch(() => undefined),
    );
    return result;
  }
}

function redemptionOf(props: RedemptionProps | undefined): Redemption | null {
  return props === undefined ? null : Redemption.restore(structuredClone(props));
}

function voucherOf(props: VoucherProps | undefined): Voucher | null {
  return props === undefined ? null : Voucher.restore(structuredClone(props));
}
