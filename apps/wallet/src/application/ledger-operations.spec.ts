import { FixedClock, SequentialIdGenerator } from '@mall/testing';
import {
  ADMIN,
  CUSTOMER,
  InMemoryBalanceCache,
  InMemoryEarningRuleRepository,
  InMemoryLedger,
  OTHER_CUSTOMER,
} from '../../test/fakes';
import { EarningRule } from '../domain/earning-rule';
import { InsufficientBalanceError } from '../domain/errors';
import { LedgerEntryType, LedgerOrigin } from '../domain/ledger-entry';
import { DebitNotFoundError, IdempotencyKeyReusedError, WalletNotFoundError } from './errors';
import type { PostingResult } from './ports';
import {
  AdjustBalance,
  CreditPurchase,
  DebitRedemption,
  OpenWallet,
  ReverseRedemption,
} from './ledger-operations';

const NOW = new Date('2026-12-10T12:00:00.000Z');
const APPROVED_AT = new Date('2026-12-10T11:00:00.000Z');
const PURCHASE = '00000000-0000-4000-8000-0000000000b1';
const REDEMPTION = '00000000-0000-4000-8000-0000000000d1';
const KEY = '00000000-0000-4000-8000-0000000000e1';
let messages = 0;
const message = (consumer = 'wallet.test') => {
  messages += 1;
  return { consumer, messageId: `message-${String(messages)}` };
};

function setup() {
  const ledger = new InMemoryLedger();
  const rules = new InMemoryEarningRuleRepository();
  const cache = new InMemoryBalanceCache();
  const ids = new SequentialIdGenerator();
  const clock = new FixedClock(NOW);
  return {
    ledger,
    rules,
    cache,
    clock,
    open: new OpenWallet(ledger, clock),
    credit: new CreditPurchase(ledger, rules, cache, ids, clock),
    debit: new DebitRedemption(ledger, cache, ids, clock),
    reverse: new ReverseRedemption(ledger, cache, ids, clock),
    adjust: new AdjustBalance(ledger, cache, ids, clock),
  };
}

type Subject = ReturnType<typeof setup>;

function creditPurchase(
  subject: Subject,
  overrides: Partial<{ purchaseId: string; amountCents: number; category: string }> = {},
  processed = message(),
) {
  return subject.credit.execute({
    purchaseId: PURCHASE,
    customerId: CUSTOMER,
    category: 'FOOD',
    amountCents: 10_000,
    approvedAt: APPROVED_AT,
    message: processed,
    ...overrides,
  });
}

function debitRedemption(subject: Subject, points: number, processed = message()) {
  return subject.debit.execute({
    redemptionId: REDEMPTION,
    customerId: CUSTOMER,
    points,
    requestedAt: APPROVED_AT,
    message: processed,
  });
}

describe('ledger operations', () => {
  it('FR-WA01: opens the wallet of a customer only, once', async () => {
    const subject = setup();

    await expect(subject.open.execute({ userId: CUSTOMER, role: 'CUSTOMER' })).resolves.toBe(true);
    await expect(subject.open.execute({ userId: CUSTOMER, role: 'CUSTOMER' })).resolves.toBe(true);
    await expect(subject.open.execute({ userId: ADMIN, role: 'ADMIN' })).resolves.toBe(false);
    await expect(subject.open.execute({ userId: OTHER_CUSTOMER, role: 'MERCHANT' })).resolves.toBe(
      false,
    );

    await expect(subject.ledger.findWallet(CUSTOMER)).resolves.toEqual({
      customerId: CUSTOMER,
      balance: 0,
      version: 0,
    });
    await expect(subject.ledger.findWallet(ADMIN)).resolves.toBeNull();
    await expect(subject.ledger.findWallet(OTHER_CUSTOMER)).resolves.toBeNull();
  });

  it('FR-WA02 FR-WA04: credits at the default 1× without a rule, and caches the new balance', async () => {
    const subject = setup();

    await expect(creditPurchase(subject, { amountCents: 999 })).resolves.toBe('credited');

    const [entry] = await subject.ledger.statement(CUSTOMER, {
      beforeSequence: null,
      types: [],
      from: null,
      to: null,
      limit: 10,
    });
    expect(entry).toMatchObject({
      type: LedgerEntryType.CREDIT,
      points: 9,
      balanceAfter: 9,
      origin: { type: LedgerOrigin.PURCHASE, id: PURCHASE },
      rule: { ruleId: null, multiplierHundredths: 100 },
      occurredAt: APPROVED_AT,
      recordedAt: NOW,
    });
    await expect(subject.cache.get(CUSTOMER)).resolves.toEqual({
      customerId: CUSTOMER,
      balance: 9,
      version: 1,
    });
  });

  it('FR-WA02 FR-WA03: credits under the rule of the category in force at the approval, not at consumption', async () => {
    const subject = setup();
    const early = new Date('2026-12-10T10:00:00.000Z');
    await subject.rules.add(
      EarningRule.create({
        id: 'rule-double',
        category: 'FOOD',
        multiplierHundredths: 200,
        validFrom: early,
        validUntil: NOW,
        createdBy: ADMIN,
        now: early,
      }),
    );
    // Consumed after the rule ended: the approval time still decides.
    subject.clock.set(new Date('2026-12-11T12:00:00.000Z'));

    await creditPurchase(subject, { amountCents: 999 });
    await creditPurchase(subject, {
      purchaseId: '00000000-0000-4000-8000-0000000000b2',
      amountCents: 999,
      category: 'BOOKS',
    });

    await expect(subject.ledger.findWallet(CUSTOMER)).resolves.toMatchObject({ balance: 19 + 9 });
    const entries = await subject.ledger.statement(CUSTOMER, {
      beforeSequence: null,
      types: [],
      from: null,
      to: null,
      limit: 10,
    });
    expect(entries.map((entry) => entry.rule)).toEqual([
      { ruleId: null, multiplierHundredths: 100 },
      { ruleId: 'rule-double', multiplierHundredths: 200 },
    ]);
  });

  it('FR-WA02: an unknown category earns at the default instead of failing', async () => {
    const subject = setup();

    await expect(creditPurchase(subject, { category: 'TOYS', amountCents: 500 })).resolves.toBe(
      'credited',
    );
    await expect(subject.ledger.findWallet(CUSTOMER)).resolves.toMatchObject({ balance: 5 });
  });

  it('FR-WA01 FR-WA02: an amount that earns nothing still opens the wallet, with no entry', async () => {
    const subject = setup();

    await expect(creditPurchase(subject, { amountCents: 99 })).resolves.toBe('nothing-to-credit');

    await expect(subject.ledger.findWallet(CUSTOMER)).resolves.toEqual({
      customerId: CUSTOMER,
      balance: 0,
      version: 0,
    });
    await expect(subject.cache.get(CUSTOMER)).resolves.toBeNull();
  });

  it('NFR-WA01: the same message, or the same purchase in another message, credits once', async () => {
    const subject = setup();
    const processed = message();

    await expect(creditPurchase(subject, {}, processed)).resolves.toBe('credited');
    await expect(creditPurchase(subject, {}, processed)).resolves.toBe('already-processed');
    await expect(creditPurchase(subject)).resolves.toBe('duplicate');

    await expect(subject.ledger.findWallet(CUSTOMER)).resolves.toEqual({
      customerId: CUSTOMER,
      balance: 100,
      version: 1,
    });
  });

  it('FR-WA06: debits, caches the balance and publishes PointsDebited', async () => {
    const subject = setup();
    await creditPurchase(subject);

    await expect(debitRedemption(subject, 60)).resolves.toBe('debited');

    await expect(subject.ledger.findWallet(CUSTOMER)).resolves.toMatchObject({
      balance: 40,
      version: 2,
    });
    await expect(subject.cache.get(CUSTOMER)).resolves.toMatchObject({ balance: 40, version: 2 });
    expect(subject.ledger.events.map((event) => [event.contract.type, event.payload])).toEqual([
      [
        'PointsDebited',
        {
          redemptionId: REDEMPTION,
          customerId: CUSTOMER,
          points: 60,
          entryId: '00000000-0000-4000-8000-000000000002',
          debitedAt: NOW.toISOString(),
        },
      ],
    ]);
  });

  it('FR-WA06 NFR-WA03: a debit of the whole balance passes; one point more is rejected', async () => {
    const exact = setup();
    await creditPurchase(exact);
    await expect(debitRedemption(exact, 100)).resolves.toBe('debited');
    await expect(exact.ledger.findWallet(CUSTOMER)).resolves.toMatchObject({ balance: 0 });

    const over = setup();
    await creditPurchase(over);
    await expect(debitRedemption(over, 101)).resolves.toBe('rejected');
    await expect(over.ledger.findWallet(CUSTOMER)).resolves.toMatchObject({
      balance: 100,
      version: 1,
    });
    expect(over.ledger.events.map((event) => [event.contract.type, event.payload])).toEqual([
      [
        'PointsDebitRejected',
        {
          redemptionId: REDEMPTION,
          customerId: CUSTOMER,
          reason: 'INSUFFICIENT_BALANCE',
          rejectedAt: NOW.toISOString(),
        },
      ],
    ]);
  });

  it('FR-WA06: a customer without a wallet is rejected for insufficient balance', async () => {
    const subject = setup();

    await expect(debitRedemption(subject, 1)).resolves.toBe('rejected');

    expect(subject.ledger.events.map((event) => event.contract.type)).toEqual([
      'PointsDebitRejected',
    ]);
    await expect(subject.ledger.findWallet(CUSTOMER)).resolves.toBeNull();
  });

  it('NFR-WA01: a redelivered debit request publishes no second answer', async () => {
    const subject = setup();
    await creditPurchase(subject);
    const processed = message();

    await debitRedemption(subject, 10, processed);
    await expect(debitRedemption(subject, 10, processed)).resolves.toBe('already-processed');
    await expect(debitRedemption(subject, 10)).resolves.toBe('duplicate');

    await expect(subject.ledger.findWallet(CUSTOMER)).resolves.toMatchObject({ balance: 90 });
    expect(subject.ledger.events.map((event) => event.contract.type)).toEqual(['PointsDebited']);
  });

  it('FR-WA07: reverses a cancelled redemption once and caches the restored balance', async () => {
    const subject = setup();
    await creditPurchase(subject);
    await debitRedemption(subject, 70);
    const processed = message();
    const cancel = (by = processed) =>
      subject.reverse.execute({
        redemptionId: REDEMPTION,
        customerId: CUSTOMER,
        cancelledAt: NOW,
        message: by,
      });

    await expect(cancel()).resolves.toBe('reversed');
    await expect(cancel()).resolves.toBe('already-processed');
    await expect(cancel(message())).resolves.toBe('duplicate');

    await expect(subject.ledger.findWallet(CUSTOMER)).resolves.toMatchObject({
      balance: 100,
      version: 3,
    });
    await expect(subject.cache.get(CUSTOMER)).resolves.toMatchObject({ balance: 100, version: 3 });
    const [reversal] = await subject.ledger.statement(CUSTOMER, {
      beforeSequence: null,
      types: [LedgerEntryType.REVERSAL],
      from: null,
      to: null,
      limit: 10,
    });
    expect(reversal).toMatchObject({
      points: 70,
      balanceAfter: 100,
      origin: { type: LedgerOrigin.REDEMPTION, id: REDEMPTION },
    });
  });

  it('FR-WA07: a cancellation without a debit, or of another customer, fails to be retried', async () => {
    const subject = setup();
    await creditPurchase(subject);
    const cancel = (customerId: string) =>
      subject.reverse.execute({
        redemptionId: REDEMPTION,
        customerId,
        cancelledAt: NOW,
        message: message(),
      });

    await expect(cancel(CUSTOMER)).rejects.toThrow(DebitNotFoundError);
    await debitRedemption(subject, 10);
    await expect(cancel(OTHER_CUSTOMER)).rejects.toThrow(DebitNotFoundError);
  });

  it('FR-WA09: adjusts either way with the reason and the admin, once per key', async () => {
    const subject = setup();
    await creditPurchase(subject);
    const input = {
      customerId: CUSTOMER,
      points: -40,
      reason: 'Credited twice by mistake',
      actorId: ADMIN,
      idempotencyKey: KEY,
    };

    const first = await subject.adjust.execute(input);
    const repeated = await subject.adjust.execute(input);

    expect(first.created).toBe(true);
    expect(first.entry).toMatchObject({
      type: LedgerEntryType.ADJUSTMENT,
      points: -40,
      balanceAfter: 60,
      reason: 'Credited twice by mistake',
      actorId: ADMIN,
      origin: { type: LedgerOrigin.ADMIN, id: KEY },
    });
    expect(repeated).toEqual({ entry: first.entry, created: false });
    await expect(subject.ledger.findWallet(CUSTOMER)).resolves.toMatchObject({ balance: 60 });
    await expect(subject.cache.get(CUSTOMER)).resolves.toMatchObject({ balance: 60 });
  });

  it.each([
    ['another customer', { customerId: OTHER_CUSTOMER }],
    ['other points', { points: -41 }],
    ['another reason', { reason: 'Something else' }],
  ])('FR-WA09: a key reused for %s is a conflict', async (_case, change) => {
    const subject = setup();
    await creditPurchase(subject);
    await subject.open.execute({ userId: OTHER_CUSTOMER, role: 'CUSTOMER' });
    const input = {
      customerId: CUSTOMER,
      points: -40,
      reason: 'Credited twice by mistake',
      actorId: ADMIN,
      idempotencyKey: KEY,
    };
    await subject.adjust.execute(input);

    await expect(subject.adjust.execute({ ...input, ...change })).rejects.toThrow(
      IdempotencyKeyReusedError,
    );
  });

  it('FR-WA09 NFR-WA03: an adjustment below zero or of an unknown wallet is refused', async () => {
    const subject = setup();
    await creditPurchase(subject);
    const adjust = (customerId: string, points: number) =>
      subject.adjust.execute({
        customerId,
        points,
        reason: 'Correction',
        actorId: ADMIN,
        idempotencyKey: `${customerId}-${String(points)}`,
      });

    await expect(adjust(CUSTOMER, -101)).rejects.toThrow(InsufficientBalanceError);
    await expect(adjust(OTHER_CUSTOMER, 10)).rejects.toThrow(WalletNotFoundError);
    await expect(adjust(CUSTOMER, -100)).resolves.toMatchObject({ entry: { balanceAfter: 0 } });
  });
});

class ScriptedLedger extends InMemoryLedger {
  outcome: PostingResult | null = null;

  override async post(...args: Parameters<InMemoryLedger['post']>): Promise<PostingResult> {
    return this.outcome ?? super.post(...args);
  }
}

describe('ledger operations given an outcome the ledger must never give', () => {
  function scripted() {
    const ledger = new ScriptedLedger();
    const cache = new InMemoryBalanceCache();
    const ids = new SequentialIdGenerator();
    const clock = new FixedClock(NOW);
    return {
      ledger,
      credit: new CreditPurchase(ledger, new InMemoryEarningRuleRepository(), cache, ids, clock),
      debit: new DebitRedemption(ledger, cache, ids, clock),
      reverse: new ReverseRedemption(ledger, cache, ids, clock),
      adjust: new AdjustBalance(ledger, cache, ids, clock),
    };
  }

  it('a credit refuses to end without a wallet', async () => {
    const subject = scripted();
    subject.ledger.outcome = { status: 'no-wallet' };

    await expect(
      subject.credit.execute({
        purchaseId: PURCHASE,
        customerId: CUSTOMER,
        category: 'FOOD',
        amountCents: 10_000,
        approvedAt: APPROVED_AT,
        message: message(),
      }),
    ).rejects.toThrow('a credit cannot end as no-wallet');
  });

  it('a reversal refuses to end with an insufficient balance', async () => {
    const subject = scripted();
    await subject.ledger.open(CUSTOMER);
    await subject.adjust.execute({
      customerId: CUSTOMER,
      points: 50,
      reason: 'seed',
      actorId: ADMIN,
      idempotencyKey: KEY,
    });
    await subject.debit.execute({
      redemptionId: REDEMPTION,
      customerId: CUSTOMER,
      points: 20,
      requestedAt: APPROVED_AT,
      message: message(),
    });
    subject.ledger.outcome = { status: 'insufficient-balance' };

    await expect(
      subject.reverse.execute({
        redemptionId: REDEMPTION,
        customerId: CUSTOMER,
        cancelledAt: APPROVED_AT,
        message: message(),
      }),
    ).rejects.toThrow('a reversal cannot end as insufficient-balance');
  });

  it('an adjustment refuses to end as an already processed message', async () => {
    const subject = scripted();
    subject.ledger.outcome = { status: 'already-processed' };

    await expect(
      subject.adjust.execute({
        customerId: CUSTOMER,
        points: 50,
        reason: 'seed',
        actorId: ADMIN,
        idempotencyKey: KEY,
      }),
    ).rejects.toThrow('an adjustment cannot end as already-processed');
  });
});
