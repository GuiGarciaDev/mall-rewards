import { InvalidRewardError, OutOfStockError, RewardNotAvailableError } from './errors';
import { assertStockDelta, type DetailsInput, detailsOf, LIMITS, Reward } from './reward';

const NOW = new Date('2026-12-10T12:00:00.000Z');
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs);
const HOUR = 60 * 60 * 1000;
const ADMIN = '00000000-0000-4000-8000-0000000000a1';
const STORE = '00000000-0000-4000-8000-00000000005a';

type CreateInput = Parameters<typeof Reward.create>[0];

function create(overrides: Partial<CreateInput> = {}): Reward {
  return Reward.create({
    id: 'reward-1',
    title: '2 hours of parking',
    description: 'Any car park of the mall.',
    details: { type: 'PARKING', hours: 2 },
    pointsCost: 300,
    stock: 10,
    displayFrom: at(-HOUR),
    displayUntil: at(HOUR),
    fundedBy: 'MALL',
    createdBy: ADMIN,
    now: NOW,
    ...overrides,
  });
}

function invalid(work: () => unknown, message: string): void {
  expect(work).toThrow(new InvalidRewardError(message));
}

describe('Reward', () => {
  it('FR-RW01: creates a reward with a points cost, stock, display period and funder', () => {
    expect(create().toProps()).toEqual({
      id: 'reward-1',
      title: '2 hours of parking',
      description: 'Any car park of the mall.',
      details: { type: 'PARKING', hours: 2 },
      pointsCost: 300,
      stock: 10,
      displayFrom: at(-HOUR),
      displayUntil: at(HOUR),
      fundedBy: 'MALL',
      active: true,
      createdBy: ADMIN,
      createdAt: NOW,
      updatedAt: NOW,
    });
  });

  it('FR-RW01: creates each type with its own fields', () => {
    expect(create({ details: { type: 'CINEMA', tickets: 2 } }).details).toEqual({
      type: 'CINEMA',
      tickets: 2,
    });
    const discount = create({
      details: { type: 'STORE_DISCOUNT', storeId: STORE, percentOff: 15 },
      fundedBy: 'STORE',
    });
    expect(discount.details).toEqual({ type: 'STORE_DISCOUNT', storeId: STORE, percentOff: 15 });
    expect(discount.storeId).toBe(STORE);
    expect(discount.type).toBe('STORE_DISCOUNT');
    expect(create().storeId).toBeNull();
  });

  it('FR-RW01: trims the title and the description', () => {
    const reward = create({ title: '  Cinema  ', description: '  Two seats ' });
    expect(reward.toProps()).toMatchObject({ title: 'Cinema', description: 'Two seats' });
  });

  it('FR-RW01: a title of 1 to 120 characters', () => {
    expect(create({ title: 'x' }).toProps().title).toBe('x');
    expect(create({ title: 'x'.repeat(120) }).toProps().title).toHaveLength(120);
    invalid(() => create({ title: '   ' }), 'the title must have 1 to 120 characters');
    invalid(() => create({ title: 'x'.repeat(121) }), 'the title must have 1 to 120 characters');
  });

  it('FR-RW01: a description of at most 1000 characters, empty allowed', () => {
    expect(create({ description: '' }).toProps().description).toBe('');
    expect(create({ description: 'x'.repeat(1_000) }).toProps().description).toHaveLength(1_000);
    invalid(
      () => create({ description: 'x'.repeat(1_001) }),
      'the description must have at most 1000 characters',
    );
  });

  it('FR-RW01 NFR-G04: a whole points cost from 1 to the maximum', () => {
    const message = 'the points cost must be a whole number from 1 to 10000000';
    expect(create({ pointsCost: 1 }).pointsCost).toBe(1);
    expect(create({ pointsCost: LIMITS.maxPointsCost }).pointsCost).toBe(LIMITS.maxPointsCost);
    invalid(() => create({ pointsCost: 0 }), message);
    invalid(() => create({ pointsCost: LIMITS.maxPointsCost + 1 }), message);
    invalid(() => create({ pointsCost: 1.5 }), message);
  });

  it('FR-RW01: a whole stock from 0 to the maximum', () => {
    const message = 'the stock must be a whole number from 0 to 1000000';
    expect(create({ stock: 0 }).stock).toBe(0);
    expect(create({ stock: LIMITS.maxStock }).stock).toBe(LIMITS.maxStock);
    invalid(() => create({ stock: -1 }), message);
    invalid(() => create({ stock: LIMITS.maxStock + 1 }), message);
    invalid(() => create({ stock: 2.5 }), message);
  });

  it('FR-RW01: fundedBy is MALL or STORE, and STORE only for a store discount', () => {
    invalid(() => create({ fundedBy: 'BANK' }), 'fundedBy must be one of MALL, STORE');
    invalid(() => create({ fundedBy: 'STORE' }), 'only a store discount can be funded by a store');
    invalid(
      () => create({ details: { type: 'CINEMA', tickets: 1 }, fundedBy: 'STORE' }),
      'only a store discount can be funded by a store',
    );
    expect(
      create({
        details: { type: 'STORE_DISCOUNT', storeId: STORE, percentOff: 10 },
        fundedBy: 'MALL',
      }).toProps().fundedBy,
    ).toBe('MALL');
  });

  it('FR-RW01: the display period ends after it starts, or never', () => {
    const message = 'the display period must end after it starts';
    invalid(() => create({ displayFrom: NOW, displayUntil: NOW }), message);
    invalid(() => create({ displayFrom: NOW, displayUntil: at(-1) }), message);
    expect(create({ displayFrom: NOW, displayUntil: at(1) }).toProps().displayUntil).toEqual(at(1));
    expect(create({ displayUntil: null }).toProps().displayUntil).toBeNull();
  });

  it('FR-RW03: is displayed from the start, included, to the end, excluded', () => {
    const reward = create({ displayFrom: NOW, displayUntil: at(HOUR) });
    expect(reward.isDisplayedAt(at(-1))).toBe(false);
    expect(reward.isDisplayedAt(NOW)).toBe(true);
    expect(reward.isDisplayedAt(at(HOUR - 1))).toBe(true);
    expect(reward.isDisplayedAt(at(HOUR))).toBe(false);
    expect(create({ displayUntil: null }).isDisplayedAt(at(1_000 * HOUR))).toBe(true);
  });

  it('FR-RW03: an inactive reward is not displayed', () => {
    const reward = create();
    reward.change({ active: false }, NOW);
    expect(reward.isDisplayedAt(NOW)).toBe(false);
  });

  it('FR-RW05: is redeemable while displayed and with at least one unit', () => {
    expect(() => {
      create({ stock: 1 }).assertRedeemable(NOW);
    }).not.toThrow();
    expect(() => {
      create({ stock: 0 }).assertRedeemable(NOW);
    }).toThrow(OutOfStockError);
    expect(() => {
      create({ displayFrom: at(1) }).assertRedeemable(NOW);
    }).toThrow(RewardNotAvailableError);
    expect(() => {
      create({ displayFrom: at(1), stock: 0 }).assertRedeemable(NOW);
    }).toThrow(RewardNotAvailableError);
  });

  it('FR-RW01: changes the editable fields and records when', () => {
    const reward = create();
    reward.change(
      {
        title: 'Three hours',
        description: 'More time',
        details: { hours: 3 },
        pointsCost: 450,
        displayFrom: at(-2 * HOUR),
        displayUntil: null,
        active: false,
      },
      at(5),
    );
    expect(reward.toProps()).toEqual({
      ...create().toProps(),
      title: 'Three hours',
      description: 'More time',
      details: { type: 'PARKING', hours: 3 },
      pointsCost: 450,
      displayFrom: at(-2 * HOUR),
      displayUntil: null,
      active: false,
      updatedAt: at(5),
    });
  });

  it('FR-RW01: a change keeps the fields it does not name', () => {
    const reward = create({ details: { type: 'STORE_DISCOUNT', storeId: STORE, percentOff: 10 } });
    reward.change({ details: { percentOff: 20, storeId: undefined } }, NOW);
    expect(reward.details).toEqual({ type: 'STORE_DISCOUNT', storeId: STORE, percentOff: 20 });
    reward.change({ fundedBy: 'STORE' }, NOW);
    expect(reward.toProps()).toMatchObject({ fundedBy: 'STORE', title: '2 hours of parking' });
  });

  it('FR-RW01: a change to fields of another type is refused and changes nothing', () => {
    const reward = create();
    invalid(() => {
      reward.change({ title: 'New', details: { tickets: 2 } }, NOW);
    }, 'tickets do not apply to PARKING');
    invalid(() => {
      reward.change({ title: 'New', displayUntil: at(-2 * HOUR) }, NOW);
    }, 'the display period must end after it starts');
    invalid(() => {
      reward.change({ fundedBy: 'STORE' }, NOW);
    }, 'only a store discount can be funded by a store');
    expect(reward.toProps()).toEqual(create().toProps());
  });

  it('FR-RW06: a snapshot keeps what a voucher describes, apart from later changes', () => {
    const reward = create();
    const snapshot = reward.snapshot();
    reward.change({ title: 'Changed', details: { hours: 5 } }, NOW);
    expect(snapshot).toEqual({
      rewardId: 'reward-1',
      title: '2 hours of parking',
      details: { type: 'PARKING', hours: 2 },
      fundedBy: 'MALL',
      pointsCost: 300,
    });
  });

  it('toProps and restore are copies', () => {
    const reward = create();
    const props = reward.toProps();
    props.title = 'Mutated';
    (props.details as { hours: number }).hours = 9;
    expect(reward.toProps().title).toBe('2 hours of parking');
    expect(reward.details).toEqual({ type: 'PARKING', hours: 2 });
    const restored = Reward.restore(reward.toProps());
    restored.change({ title: 'Other' }, NOW);
    expect(reward.toProps().title).toBe('2 hours of parking');
  });
});

describe('detailsOf', () => {
  const details = (input: DetailsInput) => detailsOf(input);

  it.each([
    ['PARKING', 'hours', 24],
    ['CINEMA', 'tickets', 10],
  ] as const)('NFR-RW01: %s needs whole %s from 1 to %i', (type, field, max) => {
    const message = `${field} must be a whole number from 1 to ${String(max)}`;
    expect(details({ type, [field]: 1 })).toEqual({ type, [field]: 1 });
    expect(details({ type, [field]: max })).toEqual({ type, [field]: max });
    invalid(() => details({ type }), message);
    invalid(() => details({ type, [field]: 0 }), message);
    invalid(() => details({ type, [field]: max + 1 }), message);
    invalid(() => details({ type, [field]: 1.5 }), message);
  });

  it('NFR-RW01: a store discount needs a store and a whole percentage from 1 to 100', () => {
    const message = 'percentOff must be a whole number from 1 to 100';
    expect(details({ type: 'STORE_DISCOUNT', storeId: STORE, percentOff: 1 })).toEqual({
      type: 'STORE_DISCOUNT',
      storeId: STORE,
      percentOff: 1,
    });
    expect(details({ type: 'STORE_DISCOUNT', storeId: STORE, percentOff: 100 })).toMatchObject({
      percentOff: 100,
    });
    invalid(() => details({ type: 'STORE_DISCOUNT', storeId: STORE }), message);
    invalid(() => details({ type: 'STORE_DISCOUNT', storeId: STORE, percentOff: 0 }), message);
    invalid(() => details({ type: 'STORE_DISCOUNT', storeId: STORE, percentOff: 101 }), message);
    invalid(
      () => details({ type: 'STORE_DISCOUNT', percentOff: 10 }),
      'a store discount needs its storeId',
    );
    invalid(
      () => details({ type: 'STORE_DISCOUNT', storeId: '', percentOff: 10 }),
      'a store discount needs its storeId',
    );
  });

  it('NFR-RW01: refuses the fields of another type', () => {
    expect(() => details({ type: 'PARKING', hours: 2, tickets: 1 })).toThrow(
      new InvalidRewardError('tickets do not apply to PARKING'),
    );
    expect(() => details({ type: 'CINEMA', tickets: 1, storeId: STORE, percentOff: 5 })).toThrow(
      new InvalidRewardError('storeId, percentOff do not apply to CINEMA'),
    );
    expect(() =>
      details({ type: 'STORE_DISCOUNT', storeId: STORE, percentOff: 5, hours: 1 }),
    ).toThrow(new InvalidRewardError('hours do not apply to STORE_DISCOUNT'));
  });

  it('NFR-RW01: refuses an unknown type', () => {
    expect(() => details({ type: 'SPA', hours: 1 })).toThrow(
      new InvalidRewardError('the type must be one of PARKING, CINEMA, STORE_DISCOUNT'),
    );
  });
});

describe('assertStockDelta', () => {
  const message = 'the stock change must be a whole number from 1 to 1000000 units, up or down';

  it('FR-RW01: accepts whole changes up or down, up to the maximum', () => {
    for (const delta of [1, -1, LIMITS.maxStock, -LIMITS.maxStock]) {
      expect(() => {
        assertStockDelta(delta);
      }).not.toThrow();
    }
  });

  it('FR-RW01: refuses zero, fractions and changes past the maximum', () => {
    for (const delta of [0, 0.5, LIMITS.maxStock + 1, -LIMITS.maxStock - 1]) {
      expect(() => {
        assertStockDelta(delta);
      }).toThrow(new InvalidRewardError(message));
    }
  });
});
