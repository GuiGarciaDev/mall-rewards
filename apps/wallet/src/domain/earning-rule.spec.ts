import { STORE_CATEGORIES } from '@mall/contracts';
import { categoryOf, EarningRule } from './earning-rule';
import {
  InvalidCategoryError,
  InvalidMultiplierError,
  InvalidRulePeriodError,
  RuleNotEditableError,
} from './errors';

const NOW = new Date('2026-12-10T12:00:00.000Z');
const at = (offsetHours: number) => new Date(NOW.getTime() + offsetHours * 60 * 60 * 1000);
const ADMIN = '00000000-0000-4000-8000-0000000000a1';

function rule(
  overrides: Partial<{
    id: string;
    category: string;
    multiplierHundredths: number;
    validFrom: Date;
    validUntil: Date | null;
  }> = {},
): EarningRule {
  return EarningRule.create({
    id: 'rule-1',
    category: 'FASHION',
    multiplierHundredths: 200,
    validFrom: at(1),
    validUntil: at(25),
    createdBy: ADMIN,
    now: NOW,
    ...overrides,
  });
}

/** A rule as it is stored, for the instants a test moves past. */
function stored(validFrom: Date, validUntil: Date | null): EarningRule {
  return EarningRule.restore({
    ...rule().toProps(),
    validFrom,
    validUntil,
  });
}

describe('EarningRule', () => {
  it('FR-WA03: creates a rule for a category, multiplier and period', () => {
    expect(rule().toProps()).toEqual({
      id: 'rule-1',
      category: 'FASHION',
      multiplierHundredths: 200,
      validFrom: at(1),
      validUntil: at(25),
      createdBy: ADMIN,
      createdAt: NOW,
      updatedAt: NOW,
    });
  });

  it('FR-WA03: accepts every store category and nothing else', () => {
    for (const category of STORE_CATEGORIES) {
      expect(categoryOf(category)).toBe(category);
    }
    expect(() => categoryOf('fashion')).toThrow(InvalidCategoryError);
    expect(() => rule({ category: 'TOYS' })).toThrow(InvalidCategoryError);
  });

  it.each([0, 1_001, 1.5, -100])('FR-WA03: refuses the multiplier %p', (multiplierHundredths) => {
    expect(() => rule({ multiplierHundredths })).toThrow(InvalidMultiplierError);
  });

  it('FR-WA03: accepts the multipliers at both bounds', () => {
    expect(rule({ multiplierHundredths: 1 }).multiplierHundredths).toBe(1);
    expect(rule({ multiplierHundredths: 1_000 }).multiplierHundredths).toBe(1_000);
  });

  it('ADR 0018: starts now or later, never in the past', () => {
    expect(rule({ validFrom: NOW }).validFrom).toEqual(NOW);
    expect(() => rule({ validFrom: new Date(NOW.getTime() - 1) })).toThrow(
      new InvalidRulePeriodError('a rule cannot start in the past'),
    );
  });

  it('FR-WA03: ends after it starts, or never', () => {
    expect(rule({ validUntil: null }).validUntil).toBeNull();
    expect(rule({ validUntil: new Date(at(1).getTime() + 1) }).validUntil).toEqual(
      new Date(at(1).getTime() + 1),
    );
    expect(() => rule({ validUntil: at(1) })).toThrow(
      new InvalidRulePeriodError('the end must come after the start'),
    );
    expect(() => rule({ validUntil: at(0) })).toThrow(InvalidRulePeriodError);
  });

  it('FR-WA02: applies from its first instant up to, not including, its end', () => {
    const subject = rule();

    expect(subject.appliesAt(new Date(at(1).getTime() - 1))).toBe(false);
    expect(subject.appliesAt(at(1))).toBe(true);
    expect(subject.appliesAt(new Date(at(25).getTime() - 1))).toBe(true);
    expect(subject.appliesAt(at(25))).toBe(false);
    expect(rule({ validUntil: null }).appliesAt(at(100_000))).toBe(true);
  });

  it('FR-WA03: overlaps a rule of the same category sharing an instant, not one that meets it', () => {
    const subject = rule();

    expect(subject.overlaps(rule({ id: 'b', validFrom: at(24), validUntil: at(30) }))).toBe(true);
    expect(subject.overlaps(rule({ id: 'b', validFrom: at(25), validUntil: at(30) }))).toBe(false);
    expect(subject.overlaps(rule({ id: 'b', validFrom: at(0), validUntil: at(1) }))).toBe(false);
    expect(subject.overlaps(rule({ id: 'b', validFrom: at(0), validUntil: at(2) }))).toBe(true);
    expect(subject.overlaps(rule({ id: 'b', validFrom: at(0), validUntil: null }))).toBe(true);
    expect(
      rule({ validUntil: null }).overlaps(rule({ id: 'b', validFrom: at(500), validUntil: null })),
    ).toBe(true);
    expect(subject.overlaps(rule({ id: 'b', category: 'FOOD' }))).toBe(false);
    expect(subject.overlaps(rule())).toBe(false);
  });

  it('ADR 0018: a rule not started yet can change anything, still not into the past', () => {
    const subject = rule();

    subject.change({ multiplierHundredths: 300, validFrom: at(2), validUntil: null }, at(0.5));

    expect(subject.toProps()).toMatchObject({
      multiplierHundredths: 300,
      validFrom: at(2),
      validUntil: null,
      updatedAt: at(0.5),
    });
    expect(() => {
      subject.change({ validFrom: at(0) }, at(0.5));
    }).toThrow(new InvalidRulePeriodError('a rule cannot start in the past'));
    expect(() => {
      subject.change({ validUntil: at(2) }, at(0.5));
    }).toThrow(InvalidRulePeriodError);
    expect(() => {
      subject.change({ multiplierHundredths: 0 }, at(0.5));
    }).toThrow(InvalidMultiplierError);
    expect(subject.multiplierHundredths).toBe(300);
  });

  it('ADR 0018: a rule in force can only have its end moved, to now or later', () => {
    const subject = stored(at(-1), at(10));

    subject.change({ validUntil: NOW }, NOW);
    expect(subject.validUntil).toEqual(NOW);

    const open = stored(at(-1), null);
    open.change({ validUntil: at(5) }, NOW);
    expect(open.validUntil).toEqual(at(5));
    open.change({ validUntil: null, multiplierHundredths: 200, validFrom: at(-1) }, NOW);
    expect(open.validUntil).toBeNull();

    expect(() => {
      stored(at(-1), at(10)).change({ validUntil: new Date(NOW.getTime() - 1) }, NOW);
    }).toThrow(new InvalidRulePeriodError('a rule in force cannot end in the past'));
    expect(() => {
      stored(at(-1), at(10)).change({ multiplierHundredths: 300 }, NOW);
    }).toThrow(new RuleNotEditableError('a rule in force can only have its end moved'));
    expect(() => {
      stored(at(-1), at(10)).change({ validFrom: at(-2) }, NOW);
    }).toThrow(RuleNotEditableError);
  });

  it('ADR 0018: a rule that starts exactly now is already in force', () => {
    const subject = stored(NOW, at(10));

    expect(subject.hasStarted(NOW)).toBe(true);
    expect(() => {
      subject.change({ multiplierHundredths: 300 }, NOW);
    }).toThrow(RuleNotEditableError);
    expect(() => {
      subject.assertDeletable(NOW);
    }).toThrow(RuleNotEditableError);
  });

  it('ADR 0018: a rule that ended is final', () => {
    const subject = stored(at(-10), NOW);

    expect(subject.hasEnded(NOW)).toBe(true);
    expect(subject.hasEnded(new Date(NOW.getTime() - 1))).toBe(false);
    expect(stored(at(-10), null).hasEnded(NOW)).toBe(false);
    expect(() => {
      subject.change({ validUntil: at(5) }, NOW);
    }).toThrow(new RuleNotEditableError('it has ended'));
  });

  it('ADR 0018: only a rule not started yet can be deleted', () => {
    expect(() => {
      rule().assertDeletable(new Date(at(1).getTime() - 1));
    }).not.toThrow();
    expect(() => {
      rule().assertDeletable(at(1));
    }).toThrow(new RuleNotEditableError('it has started; end it instead'));
  });

  it('restores a copy that later changes do not reach', () => {
    const original = rule();
    const copy = EarningRule.restore(original.toProps());

    copy.change({ multiplierHundredths: 500 }, NOW);

    expect(original.multiplierHundredths).toBe(200);
  });
});
