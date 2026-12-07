import type { Clock, IdGenerator } from '@mall/kernel';
import {
  assertStockDelta,
  type DetailsInput,
  type FundedBy,
  LIMITS,
  Reward,
  type RewardChanges,
  type RewardType,
} from '../domain/reward';
import type { StoreCopy } from '../domain/store';
import { RewardNotFoundError, StockAdjustmentRejectedError, UnknownStoreError } from './errors';
import type { Catalog, Page, StoreDirectory } from './ports';

export interface CatalogFilters {
  types: readonly RewardType[];
  storeId: string | null;
  fundedBy: FundedBy | null;
  maxPointsCost: number | null;
  offset: number;
  limit: number;
}

/** A reward with the local copy of its store, for a store discount. */
export interface CatalogItem {
  reward: Reward;
  store: StoreCopy | null;
}

/** FR-RW01 */
export class CreateReward {
  constructor(
    private readonly catalog: Catalog,
    private readonly stores: StoreDirectory,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  async execute(input: {
    title: string;
    description: string;
    details: DetailsInput;
    pointsCost: number;
    stock: number;
    displayFrom: Date;
    displayUntil: Date | null;
    fundedBy: string;
    createdBy: string;
  }): Promise<CatalogItem> {
    const reward = Reward.create({ ...input, id: this.ids.generate(), now: this.clock.now() });
    const store = await activeStoreOf(this.stores, reward);
    await this.catalog.add(reward);
    return { reward, store };
  }
}

/** FR-RW01: the stock is not changed here, see `AdjustRewardStock`. */
export class ChangeReward {
  constructor(
    private readonly catalog: Catalog,
    private readonly stores: StoreDirectory,
    private readonly clock: Clock,
  ) {}

  async execute(input: { rewardId: string; changes: RewardChanges }): Promise<CatalogItem> {
    const reward = await found(this.catalog, input.rewardId);
    const storeBefore = reward.storeId;
    reward.change(input.changes, this.clock.now());
    const store =
      reward.storeId === storeBefore
        ? await storeOf(this.stores, reward)
        : await activeStoreOf(this.stores, reward);
    await this.catalog.save(reward);
    return { reward, store };
  }
}

/** FR-RW01 NFR-RW03: adds or removes units without racing the redemptions that reserve them. */
export class AdjustRewardStock {
  constructor(
    private readonly catalog: Catalog,
    private readonly stores: StoreDirectory,
  ) {}

  async execute(input: { rewardId: string; delta: number }): Promise<CatalogItem> {
    assertStockDelta(input.delta);
    await found(this.catalog, input.rewardId);
    const reward = await this.catalog.adjustStock(input.rewardId, input.delta, LIMITS.maxStock);
    if (reward === null) {
      throw new StockAdjustmentRejectedError();
    }
    return { reward, store: await storeOf(this.stores, reward) };
  }
}

/** FR-RW01: any reward, displayed or not. */
export class GetReward {
  constructor(
    private readonly catalog: Catalog,
    private readonly stores: StoreDirectory,
  ) {}

  async execute(input: { rewardId: string }): Promise<CatalogItem> {
    const reward = await found(this.catalog, input.rewardId);
    return { reward, store: await storeOf(this.stores, reward) };
  }
}

/** FR-RW01: every reward, for the admin. */
export class ListRewards {
  constructor(
    private readonly catalog: Catalog,
    private readonly stores: StoreDirectory,
  ) {}

  async execute(filters: CatalogFilters): Promise<Page<CatalogItem>> {
    const page = await this.catalog.list({
      ...filters,
      displayedAt: null,
      inStockOnly: false,
      excludeStoreIds: [],
    });
    return withStores(this.stores, page);
  }
}

/**
 * FR-RW03: what a customer can redeem now: active, inside the display period, in stock and, for a
 * store discount, of a store that is active.
 */
export class BrowseCatalog {
  constructor(
    private readonly catalog: Catalog,
    private readonly stores: StoreDirectory,
    private readonly clock: Clock,
  ) {}

  async execute(filters: CatalogFilters): Promise<Page<CatalogItem>> {
    const page = await this.catalog.list({
      ...filters,
      displayedAt: this.clock.now(),
      inStockOnly: true,
      excludeStoreIds: await this.stores.inactiveIds(),
    });
    return withStores(this.stores, page);
  }
}

/** FR-RW03: one reward of the catalog; one not displayed now is not found. */
export class GetCatalogReward {
  constructor(
    private readonly catalog: Catalog,
    private readonly stores: StoreDirectory,
    private readonly clock: Clock,
  ) {}

  async execute(input: { rewardId: string }): Promise<CatalogItem> {
    const reward = await found(this.catalog, input.rewardId);
    const store = await storeOf(this.stores, reward);
    if (!reward.isDisplayedAt(this.clock.now()) || (store !== null && !store.active)) {
      throw new RewardNotFoundError();
    }
    return { reward, store };
  }
}

async function found(catalog: Catalog, rewardId: string): Promise<Reward> {
  const reward = await catalog.findById(rewardId);
  if (reward === null) {
    throw new RewardNotFoundError();
  }
  return reward;
}

async function storeOf(stores: StoreDirectory, reward: Reward): Promise<StoreCopy | null> {
  return reward.storeId === null ? null : stores.findById(reward.storeId);
}

/** FR-RW04: a new store discount names a store Rewards knows and that is active. */
async function activeStoreOf(stores: StoreDirectory, reward: Reward): Promise<StoreCopy | null> {
  if (reward.storeId === null) {
    return null;
  }
  const store = await stores.findById(reward.storeId);
  if (store?.active !== true) {
    throw new UnknownStoreError(reward.storeId);
  }
  return store;
}

async function withStores(stores: StoreDirectory, page: Page<Reward>): Promise<Page<CatalogItem>> {
  const storeIds = [
    ...new Set(page.items.flatMap((reward) => (reward.storeId === null ? [] : [reward.storeId]))),
  ];
  const known = new Map(
    (storeIds.length === 0 ? [] : await stores.findByIds(storeIds)).map((store) => [
      store.storeId,
      store,
    ]),
  );
  return {
    items: page.items.map((reward) => ({
      reward,
      store: reward.storeId === null ? null : (known.get(reward.storeId) ?? null),
    })),
    total: page.total,
  };
}
