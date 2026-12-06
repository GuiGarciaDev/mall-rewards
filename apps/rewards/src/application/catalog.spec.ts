import { ADMIN, at, DAY, reward, STORE, store, world, type World } from '../../test/fakes';
import { InvalidRewardError } from '../domain/errors';
import { LIMITS, type Reward } from '../domain/reward';
import {
  AdjustRewardStock,
  BrowseCatalog,
  type CatalogFilters,
  ChangeReward,
  CreateReward,
  GetCatalogReward,
  GetReward,
  ListRewards,
} from './catalog';
import { RewardNotFoundError, StockAdjustmentRejectedError, UnknownStoreError } from './errors';
import type { Catalog } from './ports';

const OTHER_STORE = '00000000-0000-4000-8000-00000000005b';

let w: World;

beforeEach(() => {
  w = world();
});

const filters = (overrides: Partial<CatalogFilters> = {}): CatalogFilters => ({
  types: [],
  storeId: null,
  fundedBy: null,
  maxPointsCost: null,
  offset: 0,
  limit: 20,
  ...overrides,
});

async function add(overrides: Parameters<typeof reward>[0] = {}): Promise<Reward> {
  const created = reward(overrides);
  await w.catalog.add(created);
  return created;
}

const discount = (storeId = STORE) => ({
  details: { type: 'STORE_DISCOUNT', storeId, percentOff: 10 },
});

const create = () => new CreateReward(w.catalog, w.stores, w.ids, w.clock);

describe('CreateReward', () => {
  it('FR-RW01: adds a reward to the catalog', async () => {
    const item = await create().execute({
      title: 'Cinema',
      description: 'Two seats',
      details: { type: 'CINEMA', tickets: 2 },
      pointsCost: 900,
      stock: 40,
      displayFrom: at(0),
      displayUntil: at(30 * DAY),
      fundedBy: 'MALL',
      createdBy: ADMIN,
    });

    expect(item.store).toBeNull();
    expect((await w.catalog.findById(item.reward.id))?.toProps()).toEqual({
      id: item.reward.id,
      title: 'Cinema',
      description: 'Two seats',
      details: { type: 'CINEMA', tickets: 2 },
      pointsCost: 900,
      stock: 40,
      displayFrom: at(0),
      displayUntil: at(30 * DAY),
      fundedBy: 'MALL',
      active: true,
      createdBy: ADMIN,
      createdAt: w.clock.now(),
      updatedAt: w.clock.now(),
    });
  });

  it('FR-RW01 FR-RW04: a store discount names an active store of the local copy', async () => {
    const input = {
      title: '10% off',
      description: '',
      details: { type: 'STORE_DISCOUNT', storeId: STORE, percentOff: 10 },
      pointsCost: 500,
      stock: 5,
      displayFrom: at(0),
      displayUntil: null,
      fundedBy: 'STORE',
      createdBy: ADMIN,
    };

    await expect(create().execute(input)).rejects.toThrow(new UnknownStoreError(STORE));
    await w.stores.apply(store({ active: false }));
    await expect(create().execute(input)).rejects.toThrow(UnknownStoreError);
    expect(
      (
        await w.catalog.list({
          ...filters(),
          displayedAt: null,
          inStockOnly: false,
          excludeStoreIds: [],
        })
      ).total,
    ).toBe(0);

    await w.stores.apply(store({ revision: 2 }));
    const item = await create().execute(input);
    expect(item.store).toEqual(store({ revision: 2 }));
  });
});

describe('ChangeReward', () => {
  const change = () => new ChangeReward(w.catalog, w.stores, w.clock);

  it('FR-RW01: saves the change, and never the stock it read', async () => {
    const parking = await add({ stock: 5 });
    const racing: Catalog = {
      add: (created) => w.catalog.add(created),
      save: (changed) => w.catalog.save(changed),
      adjustStock: (id, delta, max) => w.catalog.adjustStock(id, delta, max),
      list: (query) => w.catalog.list(query),
      findById: async (id) => {
        const read = await w.catalog.findById(id);
        await w.catalog.adjustStock(id, -2, LIMITS.maxStock);
        return read;
      },
    };

    await new ChangeReward(racing, w.stores, w.clock).execute({
      rewardId: parking.id,
      changes: { title: 'Three hours', details: { hours: 3 } },
    });

    expect((await w.catalog.findById(parking.id))?.toProps()).toMatchObject({
      title: 'Three hours',
      details: { type: 'PARKING', hours: 3 },
      stock: 3,
      updatedAt: w.clock.now(),
    });
  });

  it('FR-RW01: an unknown reward is not found', async () => {
    await expect(change().execute({ rewardId: 'nope', changes: {} })).rejects.toThrow(
      RewardNotFoundError,
    );
  });

  it('FR-RW04: a reward of a store that closed can still be edited, but not moved to one', async () => {
    await w.stores.apply(store());
    await w.stores.apply(store({ storeId: OTHER_STORE, active: false }));
    const offer = await add(discount());
    await w.stores.apply(store({ active: false, revision: 2 }));

    const item = await change().execute({ rewardId: offer.id, changes: { active: false } });
    expect(item.store).toEqual(store({ active: false, revision: 2 }));

    await expect(
      change().execute({ rewardId: offer.id, changes: { details: { storeId: OTHER_STORE } } }),
    ).rejects.toThrow(new UnknownStoreError(OTHER_STORE));
    expect((await w.catalog.findById(offer.id))?.storeId).toBe(STORE);
  });
});

describe('AdjustRewardStock', () => {
  const adjust = () => new AdjustRewardStock(w.catalog, w.stores);

  it('FR-RW01 NFR-RW03: adds and removes units', async () => {
    const parking = await add({ stock: 5 });

    await expect(adjust().execute({ rewardId: parking.id, delta: 3 })).resolves.toMatchObject({
      reward: expect.objectContaining({ stock: 8 }) as unknown,
    });
    await adjust().execute({ rewardId: parking.id, delta: -8 });
    expect((await w.catalog.findById(parking.id))?.stock).toBe(0);
  });

  it('NFR-RW03: never below zero nor above the maximum', async () => {
    const parking = await add({ stock: 2 });

    await expect(adjust().execute({ rewardId: parking.id, delta: -3 })).rejects.toThrow(
      StockAdjustmentRejectedError,
    );
    await expect(
      adjust().execute({ rewardId: parking.id, delta: LIMITS.maxStock - 1 }),
    ).rejects.toThrow(StockAdjustmentRejectedError);
    await expect(
      adjust().execute({ rewardId: parking.id, delta: LIMITS.maxStock - 2 }),
    ).resolves.toMatchObject({
      reward: expect.objectContaining({ stock: LIMITS.maxStock }) as unknown,
    });
  });

  it('FR-RW01: zero is refused, and an unknown reward is not found', async () => {
    const parking = await add();
    await expect(adjust().execute({ rewardId: parking.id, delta: 0 })).rejects.toThrow(
      InvalidRewardError,
    );
    await expect(adjust().execute({ rewardId: 'nope', delta: 1 })).rejects.toThrow(
      RewardNotFoundError,
    );
  });
});

describe('the admin catalog', () => {
  it('FR-RW01: lists every reward, displayed or not, with its store', async () => {
    await w.stores.apply(store());
    const hidden = await add({ pointsCost: 100, displayFrom: at(DAY), now: at(0) });
    const empty = await add({ pointsCost: 200, stock: 0 });
    const offer = await add({ ...discount(), pointsCost: 300 });

    const page = await new ListRewards(w.catalog, w.stores).execute(filters());

    expect(page.total).toBe(3);
    expect(page.items.map((item) => [item.reward.id, item.store?.name])).toEqual([
      [hidden.id, undefined],
      [empty.id, undefined],
      [offer.id, 'Sneaker Shop'],
    ]);
    await expect(
      new GetReward(w.catalog, w.stores).execute({ rewardId: hidden.id }),
    ).resolves.toMatchObject({ store: null });
    await expect(new GetReward(w.catalog, w.stores).execute({ rewardId: 'nope' })).rejects.toThrow(
      RewardNotFoundError,
    );
  });
});

describe('BrowseCatalog', () => {
  const browse = () => new BrowseCatalog(w.catalog, w.stores, w.clock);
  const ids = async (overrides: Partial<CatalogFilters> = {}) =>
    (await browse().execute(filters(overrides))).items.map((item) => item.reward.id);

  it('FR-RW03: lists what can be redeemed now, cheapest first', async () => {
    await w.stores.apply(store());
    await w.stores.apply(store({ storeId: OTHER_STORE, name: 'Closed', active: false }));
    const cinema = await add({ details: { type: 'CINEMA', tickets: 1 }, pointsCost: 700 });
    const parking = await add({ pointsCost: 200 });
    const offer = await add({ ...discount(), pointsCost: 500 });
    await add({ pointsCost: 100, stock: 0 });
    await add({ pointsCost: 100, displayFrom: at(1), now: at(0) });
    await add({ pointsCost: 100, displayUntil: at(0) });
    await add({ ...discount(OTHER_STORE), pointsCost: 100 });
    const inactive = await add({ pointsCost: 100 });
    inactive.change({ active: false }, w.clock.now());
    await w.catalog.save(inactive);

    const page = await browse().execute(filters());

    expect(page.items.map((item) => item.reward.id)).toEqual([parking.id, offer.id, cinema.id]);
    expect(page.total).toBe(3);
    expect(page.items[1]?.store?.name).toBe('Sneaker Shop');
  });

  it('FR-RW03: filters by type, store, funder and cost, the maximum included', async () => {
    await w.stores.apply(store());
    const parking = await add({ pointsCost: 200 });
    const cinema = await add({ details: { type: 'CINEMA', tickets: 1 }, pointsCost: 700 });
    const offer = await add({ ...discount(), pointsCost: 500, fundedBy: 'STORE' });

    await expect(ids({ types: ['CINEMA', 'PARKING'] })).resolves.toEqual([parking.id, cinema.id]);
    await expect(ids({ storeId: STORE })).resolves.toEqual([offer.id]);
    await expect(ids({ fundedBy: 'STORE' })).resolves.toEqual([offer.id]);
    await expect(ids({ fundedBy: 'MALL' })).resolves.toEqual([parking.id, cinema.id]);
    await expect(ids({ maxPointsCost: 500 })).resolves.toEqual([parking.id, offer.id]);
    await expect(ids({ maxPointsCost: 499 })).resolves.toEqual([parking.id]);
  });

  it('FR-RW03: pages with the total of every page', async () => {
    const created = [];
    for (const pointsCost of [100, 200, 300, 400, 500]) {
      created.push(await add({ pointsCost }));
    }

    const page = await browse().execute(filters({ offset: 2, limit: 2 }));

    expect(page.items.map((item) => item.reward.id)).toEqual([created[2]?.id, created[3]?.id]);
    expect(page.total).toBe(5);
  });

  it('FR-RW03: shows one reward only while it is displayed and its store active', async () => {
    const get = new GetCatalogReward(w.catalog, w.stores, w.clock);
    await w.stores.apply(store());
    const parking = await add();
    const later = await add({ displayFrom: at(1), now: at(0) });
    const offer = await add(discount());

    await expect(get.execute({ rewardId: parking.id })).resolves.toMatchObject({ store: null });
    await expect(get.execute({ rewardId: offer.id })).resolves.toMatchObject({ store: store() });
    await expect(get.execute({ rewardId: later.id })).rejects.toThrow(RewardNotFoundError);
    await w.stores.apply(store({ active: false, revision: 2 }));
    await expect(get.execute({ rewardId: offer.id })).rejects.toThrow(RewardNotFoundError);
    await expect(get.execute({ rewardId: 'nope' })).rejects.toThrow(RewardNotFoundError);
  });
});
