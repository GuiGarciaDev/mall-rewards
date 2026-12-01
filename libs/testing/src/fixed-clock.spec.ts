import { FixedClock } from './fixed-clock';

const start = new Date('2026-01-15T10:00:00.000Z');

describe('FixedClock', () => {
  it('returns the initial time until it is changed', () => {
    const clock = new FixedClock(start);

    expect(clock.now().toISOString()).toBe('2026-01-15T10:00:00.000Z');
    expect(clock.now().toISOString()).toBe('2026-01-15T10:00:00.000Z');
  });

  it('is not affected by later changes to the date it was created with', () => {
    const initial = new Date(start);
    const clock = new FixedClock(initial);

    initial.setUTCFullYear(2030);

    expect(clock.now().toISOString()).toBe('2026-01-15T10:00:00.000Z');
  });

  it('is not affected by changes to the dates it returns', () => {
    const clock = new FixedClock(start);

    clock.now().setUTCFullYear(2030);

    expect(clock.now().toISOString()).toBe('2026-01-15T10:00:00.000Z');
  });

  it('advances by the given number of milliseconds', () => {
    const clock = new FixedClock(start);

    clock.advanceBy(24 * 60 * 60 * 1000);
    clock.advanceBy(1);

    expect(clock.now().toISOString()).toBe('2026-01-16T10:00:00.001Z');
  });

  it('allows advancing by zero', () => {
    const clock = new FixedClock(start);

    clock.advanceBy(0);

    expect(clock.now().toISOString()).toBe('2026-01-15T10:00:00.000Z');
  });

  it('refuses to move backwards through advanceBy', () => {
    const clock = new FixedClock(start);

    expect(() => {
      clock.advanceBy(-1);
    }).toThrow(new RangeError('FixedClock cannot advance by a negative amount; use set() instead'));
    expect(clock.now().toISOString()).toBe('2026-01-15T10:00:00.000Z');
  });

  it('can be set to an arbitrary time, including the past', () => {
    const clock = new FixedClock(start);

    clock.set(new Date('2025-12-31T23:59:59.999Z'));

    expect(clock.now().toISOString()).toBe('2025-12-31T23:59:59.999Z');
  });

  it('rejects invalid dates', () => {
    const invalidDate = new RangeError('FixedClock requires a valid date');

    expect(() => new FixedClock(new Date('not a date'))).toThrow(invalidDate);
    expect(() => {
      new FixedClock(start).set(new Date(Number.NaN));
    }).toThrow(invalidDate);
  });
});
