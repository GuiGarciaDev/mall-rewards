import { ReasonRequiredError, InvalidPointsError } from './errors';
import type { EarningRule } from './earning-rule';
import { assertPositivePoints, DEFAULT_MULTIPLIER_HUNDREDTHS, pointsFor } from './points';

/** FR-WA05 */
export enum LedgerEntryType {
  CREDIT = 'CREDIT',
  DEBIT = 'DEBIT',
  REVERSAL = 'REVERSAL',
  ADJUSTMENT = 'ADJUSTMENT',
  EXPIRATION = 'EXPIRATION',
}

/** What an entry comes from; an origin is posted at most once per type (ADR 0018). */
export enum LedgerOrigin {
  PURCHASE = 'PURCHASE',
  REDEMPTION = 'REDEMPTION',
  ADMIN = 'ADMIN',
}

/** FR-WA04: the rule a credit applied; `ruleId` is `null` for the default of 1×. */
export interface AppliedRule {
  ruleId: string | null;
  multiplierHundredths: number;
}

/** An entry before the ledger gives it its place and the balance it leaves. */
export interface Posting {
  id: string;
  customerId: string;
  type: LedgerEntryType;
  /** Signed: credits and reversals positive, debits negative, adjustments either. */
  points: number;
  origin: { type: LedgerOrigin; id: string };
  rule: AppliedRule | null;
  reason: string | null;
  actorId: string | null;
  /** When it happened in the business: the approval, the redemption request, the admin's call. */
  occurredAt: Date;
  recordedAt: Date;
}

export interface LedgerEntry extends Posting {
  /** The order of the ledger: within a wallet, the order the balances were applied in. */
  sequence: number;
  balanceAfter: number;
}

const MAX_REASON_LENGTH = 500;

/**
 * FR-WA02 FR-WA04: the credit of an approved purchase under the rule in force at its approval, or
 * the default 1×. `null` when the amount earns no point (under R$ 1 at 1×).
 */
export function purchaseCredit(input: {
  id: string;
  customerId: string;
  purchaseId: string;
  amountCents: number;
  approvedAt: Date;
  rule: EarningRule | null;
  now: Date;
}): Posting | null {
  const applied: AppliedRule =
    input.rule === null
      ? { ruleId: null, multiplierHundredths: DEFAULT_MULTIPLIER_HUNDREDTHS }
      : { ruleId: input.rule.id, multiplierHundredths: input.rule.multiplierHundredths };
  const points = pointsFor(input.amountCents, applied.multiplierHundredths);
  if (points === 0) {
    return null;
  }
  return {
    id: input.id,
    customerId: input.customerId,
    type: LedgerEntryType.CREDIT,
    points,
    origin: { type: LedgerOrigin.PURCHASE, id: input.purchaseId },
    rule: applied,
    reason: null,
    actorId: null,
    occurredAt: input.approvedAt,
    recordedAt: input.now,
  };
}

/** FR-WA06 */
export function redemptionDebit(input: {
  id: string;
  customerId: string;
  redemptionId: string;
  points: number;
  requestedAt: Date;
  now: Date;
}): Posting {
  assertPositivePoints(input.points);
  return {
    id: input.id,
    customerId: input.customerId,
    type: LedgerEntryType.DEBIT,
    points: -input.points,
    origin: { type: LedgerOrigin.REDEMPTION, id: input.redemptionId },
    rule: null,
    reason: null,
    actorId: null,
    occurredAt: input.requestedAt,
    recordedAt: input.now,
  };
}

/** FR-WA07: gives back exactly what the redemption's debit took. */
export function redemptionReversal(input: {
  id: string;
  debit: LedgerEntry;
  cancelledAt: Date;
  now: Date;
}): Posting {
  if (input.debit.type !== LedgerEntryType.DEBIT) {
    throw new InvalidPointsError('only a debit can be reversed');
  }
  return {
    id: input.id,
    customerId: input.debit.customerId,
    type: LedgerEntryType.REVERSAL,
    points: -input.debit.points,
    origin: input.debit.origin,
    rule: null,
    reason: null,
    actorId: null,
    occurredAt: input.cancelledAt,
    recordedAt: input.now,
  };
}

/** FR-WA09: the admin's correction, either way, with the reason and who made it. */
export function adjustment(input: {
  id: string;
  customerId: string;
  points: number;
  reason: string;
  actorId: string;
  idempotencyKey: string;
  now: Date;
}): Posting {
  if (!Number.isSafeInteger(input.points) || input.points === 0) {
    throw new InvalidPointsError('an adjustment must be a non-zero whole number');
  }
  const reason = input.reason.trim();
  if (reason.length === 0 || reason.length > MAX_REASON_LENGTH) {
    throw new ReasonRequiredError();
  }
  return {
    id: input.id,
    customerId: input.customerId,
    type: LedgerEntryType.ADJUSTMENT,
    points: input.points,
    origin: { type: LedgerOrigin.ADMIN, id: input.idempotencyKey },
    rule: null,
    reason,
    actorId: input.actorId,
    occurredAt: input.now,
    recordedAt: input.now,
  };
}
