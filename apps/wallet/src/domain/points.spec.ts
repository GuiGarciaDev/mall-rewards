import fc from 'fast-check';
import { InsufficientBalanceError, InvalidAmountError, InvalidPointsError } from './errors';
import { assertPositivePoints, balanceAfter, pointsFor } from './points';

describe('points', () => {
  it.each([
    [999, 100, 9],
    [1_000, 100, 10],
    [99, 100, 0],
    [100, 100, 1],
    [999, 200, 19],
    [999, 150, 14],
    [12_345, 1_000, 1_234],
    [10_000, 1, 1],
    [9_999, 1, 0],
    [0, 100, 0],
  ])(
    'FR-WA02: R$ %i cents at %i hundredths earns %i points, rounded down once at the end',
    (amountCents, multiplier, points) => {
      expect(pointsFor(amountCents, multiplier)).toBe(points);
    },
  );

  it('FR-WA02: stays exact for amounts whose product with the multiplier passes 2^53', () => {
    const amountCents = Number.MAX_SAFE_INTEGER;

    expect(pointsFor(amountCents, 1_000)).toBe(Number((BigInt(amountCents) * 1_000n) / 10_000n));
  });

  it('FR-WA02: never earns more than the amount in reais times the multiplier', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 10_000_000_000 }),
        fc.integer({ min: 1, max: 1_000 }),
        (amountCents, multiplier) => {
          const points = pointsFor(amountCents, multiplier);
          const exact = (amountCents * multiplier) / 10_000;
          expect(points).toBeLessThanOrEqual(exact);
          expect(points).toBeGreaterThan(exact - 1);
        },
      ),
    );
  });

  it.each([-1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1])(
    'NFR-G04: refuses the amount %p',
    (amountCents) => {
      expect(() => pointsFor(amountCents, 100)).toThrow(InvalidAmountError);
    },
  );

  it('NFR-WA03: applies signed points down to exactly zero, never below', () => {
    expect(balanceAfter(100, 20)).toBe(120);
    expect(balanceAfter(100, -100)).toBe(0);
    expect(() => balanceAfter(100, -101)).toThrow(InsufficientBalanceError);
    expect(() => balanceAfter(0, -1)).toThrow(InsufficientBalanceError);
  });

  it('refuses a balance past the largest safe integer', () => {
    expect(balanceAfter(Number.MAX_SAFE_INTEGER - 1, 1)).toBe(Number.MAX_SAFE_INTEGER);
    expect(() => balanceAfter(Number.MAX_SAFE_INTEGER, 1)).toThrow(
      new InvalidPointsError('the result is too large'),
    );
  });

  it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])(
    'accepts only positive whole points, not %p',
    (points) => {
      expect(() => {
        assertPositivePoints(points);
      }).toThrow(new InvalidPointsError('they must be a positive whole number'));
    },
  );

  it('accepts one point and the largest safe integer', () => {
    expect(() => {
      assertPositivePoints(1);
      assertPositivePoints(Number.MAX_SAFE_INTEGER);
    }).not.toThrow();
  });
});
