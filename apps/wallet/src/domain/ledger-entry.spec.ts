import { EarningRule } from './earning-rule';
import { InvalidPointsError, ReasonRequiredError } from './errors';
import {
  adjustment,
  type LedgerEntry,
  LedgerEntryType,
  LedgerOrigin,
  purchaseCredit,
  redemptionDebit,
  redemptionReversal,
} from './ledger-entry';

const NOW = new Date('2026-12-10T12:00:00.000Z');
const APPROVED_AT = new Date('2026-12-10T11:00:00.000Z');
const CUSTOMER = '00000000-0000-4000-8000-0000000000c1';
const PURCHASE = '00000000-0000-4000-8000-0000000000b1';
const REDEMPTION = '00000000-0000-4000-8000-0000000000r1';
const ADMIN = '00000000-0000-4000-8000-0000000000a1';
const KEY = '00000000-0000-4000-8000-0000000000k1';

function credit(amountCents: number, rule: EarningRule | null = null) {
  return purchaseCredit({
    id: 'entry-1',
    customerId: CUSTOMER,
    purchaseId: PURCHASE,
    amountCents,
    approvedAt: APPROVED_AT,
    rule,
    now: NOW,
  });
}

describe('ledger entries', () => {
  it('FR-WA02 FR-WA04 FR-WA05: credits a purchase at the default 1× and records it', () => {
    expect(credit(19_990)).toEqual({
      id: 'entry-1',
      customerId: CUSTOMER,
      type: LedgerEntryType.CREDIT,
      points: 199,
      origin: { type: LedgerOrigin.PURCHASE, id: PURCHASE },
      rule: { ruleId: null, multiplierHundredths: 100 },
      reason: null,
      actorId: null,
      occurredAt: APPROVED_AT,
      recordedAt: NOW,
    });
  });

  it('FR-WA02 FR-WA04: credits under the rule given and records which', () => {
    const rule = EarningRule.create({
      id: 'rule-1',
      category: 'FOOD',
      multiplierHundredths: 200,
      validFrom: APPROVED_AT,
      validUntil: null,
      createdBy: ADMIN,
      now: APPROVED_AT,
    });

    expect(credit(999, rule)).toMatchObject({
      points: 19,
      rule: { ruleId: 'rule-1', multiplierHundredths: 200 },
    });
  });

  it('FR-WA02: nothing to credit for an amount that earns no point', () => {
    expect(credit(99)).toBeNull();
    expect(credit(100)).toMatchObject({ points: 1 });
  });

  it('FR-WA06: debits a redemption with negative points', () => {
    expect(
      redemptionDebit({
        id: 'entry-2',
        customerId: CUSTOMER,
        redemptionId: REDEMPTION,
        points: 500,
        requestedAt: APPROVED_AT,
        now: NOW,
      }),
    ).toEqual({
      id: 'entry-2',
      customerId: CUSTOMER,
      type: LedgerEntryType.DEBIT,
      points: -500,
      origin: { type: LedgerOrigin.REDEMPTION, id: REDEMPTION },
      rule: null,
      reason: null,
      actorId: null,
      occurredAt: APPROVED_AT,
      recordedAt: NOW,
    });
    expect(() =>
      redemptionDebit({
        id: 'entry-2',
        customerId: CUSTOMER,
        redemptionId: REDEMPTION,
        points: 0,
        requestedAt: APPROVED_AT,
        now: NOW,
      }),
    ).toThrow(new InvalidPointsError('they must be a positive whole number'));
  });

  it('FR-WA07: reverses exactly what a debit took, under the same origin', () => {
    const debit: LedgerEntry = {
      ...redemptionDebit({
        id: 'entry-2',
        customerId: CUSTOMER,
        redemptionId: REDEMPTION,
        points: 500,
        requestedAt: APPROVED_AT,
        now: APPROVED_AT,
      }),
      sequence: 7,
      balanceAfter: 0,
    };

    expect(
      redemptionReversal({ id: 'entry-3', debit, cancelledAt: APPROVED_AT, now: NOW }),
    ).toEqual({
      id: 'entry-3',
      customerId: CUSTOMER,
      type: LedgerEntryType.REVERSAL,
      points: 500,
      origin: { type: LedgerOrigin.REDEMPTION, id: REDEMPTION },
      rule: null,
      reason: null,
      actorId: null,
      occurredAt: APPROVED_AT,
      recordedAt: NOW,
    });
    expect(() =>
      redemptionReversal({
        id: 'entry-4',
        debit: { ...debit, type: LedgerEntryType.CREDIT, points: 500 },
        cancelledAt: APPROVED_AT,
        now: NOW,
      }),
    ).toThrow(new InvalidPointsError('only a debit can be reversed'));
  });

  it('FR-WA09: an adjustment either way, with the trimmed reason, the admin and the key', () => {
    const input = {
      id: 'entry-5',
      customerId: CUSTOMER,
      points: -30,
      reason: '  duplicated credit  ',
      actorId: ADMIN,
      idempotencyKey: KEY,
      now: NOW,
    };

    expect(adjustment(input)).toEqual({
      id: 'entry-5',
      customerId: CUSTOMER,
      type: LedgerEntryType.ADJUSTMENT,
      points: -30,
      origin: { type: LedgerOrigin.ADMIN, id: KEY },
      rule: null,
      reason: 'duplicated credit',
      actorId: ADMIN,
      occurredAt: NOW,
      recordedAt: NOW,
    });
    expect(adjustment({ ...input, points: 30 }).points).toBe(30);
  });

  it.each([0, 1.5, Number.MAX_SAFE_INTEGER + 1])(
    'FR-WA09: refuses an adjustment of %p points',
    (points) => {
      expect(() =>
        adjustment({
          id: 'e',
          customerId: CUSTOMER,
          points,
          reason: 'r',
          actorId: ADMIN,
          idempotencyKey: KEY,
          now: NOW,
        }),
      ).toThrow(new InvalidPointsError('an adjustment must be a non-zero whole number'));
    },
  );

  it.each(['', '   ', 'x'.repeat(501)])(
    'FR-WA09: refuses an adjustment without a reason of 1 to 500 characters (%#)',
    (reason) => {
      expect(() =>
        adjustment({
          id: 'e',
          customerId: CUSTOMER,
          points: 1,
          reason,
          actorId: ADMIN,
          idempotencyKey: KEY,
          now: NOW,
        }),
      ).toThrow(ReasonRequiredError);
    },
  );

  it('FR-WA09: accepts a reason of exactly 500 characters', () => {
    const reason = 'x'.repeat(500);

    expect(
      adjustment({
        id: 'e',
        customerId: CUSTOMER,
        points: 1,
        reason,
        actorId: ADMIN,
        idempotencyKey: KEY,
        now: NOW,
      }).reason,
    ).toBe(reason);
  });
});
