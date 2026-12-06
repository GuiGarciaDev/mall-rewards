import { InvalidAmountError, InsufficientBalanceError, InvalidPointsError } from './errors';

/** 100 hundredths: 1 point per R$ 1 (FR-WA02). */
export const DEFAULT_MULTIPLIER_HUNDREDTHS = 100;
export const MIN_MULTIPLIER_HUNDREDTHS = 1;
export const MAX_MULTIPLIER_HUNDREDTHS = 1_000;

const CENTS_PER_REAL_TIMES_HUNDREDTHS = 10_000n;

/**
 * FR-WA02: `floor(amountCents × multiplier / 10 000)`, in integers and rounded once at the end, so
 * R$ 9.99 at 2× gives 19 points where rounding first would give 18. BigInt keeps the product of a
 * large amount exact.
 */
export function pointsFor(amountCents: number, multiplierHundredths: number): number {
  if (!Number.isSafeInteger(amountCents) || amountCents < 0) {
    throw new InvalidAmountError();
  }
  const points =
    (BigInt(amountCents) * BigInt(multiplierHundredths)) / CENTS_PER_REAL_TIMES_HUNDREDTHS;
  return checkedPoints(points);
}

/** The balance once `points` (signed) are applied; never negative (NFR-WA03). */
export function balanceAfter(balance: number, points: number): number {
  const next = checkedPoints(BigInt(balance) + BigInt(points));
  if (next < 0) {
    throw new InsufficientBalanceError();
  }
  return next;
}

export function assertPositivePoints(points: number): void {
  if (!Number.isSafeInteger(points) || points <= 0) {
    throw new InvalidPointsError('they must be a positive whole number');
  }
}

function checkedPoints(points: bigint): number {
  if (points > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new InvalidPointsError('the result is too large');
  }
  return Number(points);
}
