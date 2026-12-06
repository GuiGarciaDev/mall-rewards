import { outgoing, PointsDebitRejected } from '@mall/contracts';
import { randomUUID } from 'node:crypto';
import type { Ledger, PostingResult } from '../../src/application/ports';
import {
  adjustment,
  LedgerEntryType,
  LedgerOrigin,
  type Posting,
  redemptionDebit,
} from '../../src/domain/ledger-entry';

export interface LedgerHarness {
  ledger: () => Ledger;
  /** The types of the events stored for the customer by committed posts, in order. */
  sent: (customerId: string) => Promise<string[]>;
}

const T0 = new Date('2026-12-10T12:00:00.000Z');
const minutes = (n: number) => new Date(T0.getTime() + n * 60_000);
const ADMIN = '00000000-0000-4000-8000-0000000000a1';

function credit(customerId: string, points: number, recordedAt = T0): Posting {
  return {
    id: randomUUID(),
    customerId,
    type: LedgerEntryType.CREDIT,
    points,
    origin: { type: LedgerOrigin.PURCHASE, id: randomUUID() },
    rule: { ruleId: null, multiplierHundredths: 100 },
    reason: null,
    actorId: null,
    occurredAt: minutes(-60),
    recordedAt,
  };
}

function debit(customerId: string, points: number, redemptionId = randomUUID()): Posting {
  return redemptionDebit({
    id: randomUUID(),
    customerId,
    redemptionId,
    points,
    requestedAt: T0,
    now: T0,
  });
}

const rejection = (customerId: string) =>
  outgoing(PointsDebitRejected, {
    redemptionId: randomUUID(),
    customerId,
    reason: 'INSUFFICIENT_BALANCE',
    rejectedAt: T0.toISOString(),
  });

const everything = {
  beforeSequence: null,
  types: [],
  from: null,
  to: null,
  limit: 100,
};

/** Run against the in-memory ledger and the Postgres one, so the fake cannot drift. */
export function ledgerContract(name: string, harness: () => Promise<LedgerHarness>) {
  describe(`${name} (ledger contract)`, () => {
    let subject: LedgerHarness;
    let ledger: Ledger;
    let customer: string;

    beforeEach(async () => {
      subject = await harness();
      ledger = subject.ledger();
      customer = randomUUID();
    });

    it('FR-WA01: opens a wallet once, empty', async () => {
      await ledger.open(customer, T0);
      await ledger.post(credit(customer, 10), { openWallet: false });
      await ledger.open(customer, T0);

      await expect(ledger.findWallet(customer)).resolves.toEqual({
        customerId: customer,
        balance: 10,
        version: 1,
      });
      await expect(ledger.findWallet(randomUUID())).resolves.toBeNull();
    });

    it('FR-WA05: posts an entry with the balance it leaves, and finds it by origin', async () => {
      const posting = credit(customer, 25);

      const result = await ledger.post(posting, { openWallet: true });

      const entry = { ...posting, sequence: expect.any(Number) as number, balanceAfter: 25 };
      expect(result).toEqual({
        status: 'posted',
        entry,
        wallet: { customerId: customer, balance: 25, version: 1 },
      });
      await expect(ledger.findByOrigin(LedgerEntryType.CREDIT, posting.origin)).resolves.toEqual(
        entry,
      );
      await expect(ledger.findByOrigin(LedgerEntryType.DEBIT, posting.origin)).resolves.toBeNull();
      await expect(ledger.statement(customer, everything)).resolves.toEqual([entry]);
    });

    it('FR-WA01: without a wallet and without opening one, posts nothing', async () => {
      await expect(ledger.post(credit(customer, 5), { openWallet: false })).resolves.toEqual({
        status: 'no-wallet',
      });
      await expect(ledger.findWallet(customer)).resolves.toBeNull();
      await expect(ledger.statement(customer, everything)).resolves.toEqual([]);
    });

    it('NFR-WA02 NFR-WA03: debits down to exactly zero and refuses one point more', async () => {
      await ledger.post(credit(customer, 100), { openWallet: true });

      await expect(ledger.post(debit(customer, 101), { openWallet: false })).resolves.toEqual({
        status: 'insufficient-balance',
      });
      await expect(ledger.findWallet(customer)).resolves.toMatchObject({
        balance: 100,
        version: 1,
      });

      const exact = await ledger.post(debit(customer, 100), { openWallet: false });
      expect(exact).toMatchObject({
        status: 'posted',
        entry: { points: -100, balanceAfter: 0 },
        wallet: { balance: 0, version: 2 },
      });
      await expect(ledger.statement(customer, everything)).resolves.toHaveLength(2);
    });

    it('ADR 0018: an origin is posted once per type; another type of the same origin is not a duplicate', async () => {
      await ledger.post(credit(customer, 100), { openWallet: true });
      const redemption = randomUUID();
      const first = await ledger.post(debit(customer, 30, redemption), { openWallet: false });

      const again = await ledger.post(debit(customer, 30, redemption), { openWallet: false });
      const reversal = await ledger.post(
        { ...debit(customer, 30, redemption), type: LedgerEntryType.REVERSAL, points: 30 },
        { openWallet: false },
      );

      expect(again).toEqual({
        status: 'duplicate',
        entry: (first as Extract<PostingResult, { status: 'posted' }>).entry,
      });
      expect(reversal).toMatchObject({ status: 'posted', wallet: { balance: 100, version: 3 } });
    });

    it('ADR 0018: the same origin id under another origin type is another origin', async () => {
      const purchase = credit(customer, 10);
      const originId = purchase.origin.id;
      await ledger.post(purchase, { openWallet: true });

      const other = await ledger.post(
        { ...credit(customer, 7), origin: { type: LedgerOrigin.ADMIN, id: originId } },
        { openWallet: false },
      );

      expect(other).toMatchObject({ status: 'posted', entry: { points: 7 } });
      await expect(
        ledger.findByOrigin(LedgerEntryType.CREDIT, { type: LedgerOrigin.ADMIN, id: originId }),
      ).resolves.toMatchObject({ points: 7 });
      await expect(
        ledger.findByOrigin(LedgerEntryType.CREDIT, { type: LedgerOrigin.PURCHASE, id: originId }),
      ).resolves.toMatchObject({ points: 10 });
    });

    it('NFR-WA01: a message is processed once, and its events are stored once with its outcome', async () => {
      await ledger.open(customer, T0);
      const processed = { consumer: 'wallet.contract', messageId: randomUUID() };
      const outcomes: string[] = [];
      const options = {
        openWallet: false,
        processed,
        eventsFor: (result: PostingResult) => {
          outcomes.push(result.status);
          return [rejection(customer)];
        },
      };

      await expect(ledger.post(debit(customer, 5), options)).resolves.toEqual({
        status: 'insufficient-balance',
      });
      await expect(ledger.post(debit(customer, 5), options)).resolves.toEqual({
        status: 'already-processed',
      });

      expect(outcomes).toEqual(['insufficient-balance']);
      await expect(subject.sent(customer)).resolves.toEqual(['PointsDebitRejected']);
    });

    it('FR-WA09: an adjustment either way keeps its reason and its admin', async () => {
      await ledger.post(credit(customer, 50), { openWallet: true });
      const posting = adjustment({
        id: randomUUID(),
        customerId: customer,
        points: -20,
        reason: 'Duplicated',
        actorId: ADMIN,
        idempotencyKey: randomUUID(),
        now: T0,
      });

      await expect(ledger.post(posting, { openWallet: false })).resolves.toMatchObject({
        status: 'posted',
        entry: { reason: 'Duplicated', actorId: ADMIN, rule: null, balanceAfter: 30 },
      });
    });

    it('FR-WA08: lists newest first, before a sequence, by type and by a half-open period', async () => {
      for (let index = 0; index < 5; index += 1) {
        await ledger.post(credit(customer, 10, minutes(index)), { openWallet: true });
      }
      await ledger.post({ ...debit(customer, 5), recordedAt: minutes(5) }, { openWallet: false });
      await ledger.post(credit(randomUUID(), 10), { openWallet: true });

      const all = await ledger.statement(customer, everything);
      const sequences = all.map((entry) => entry.sequence);
      expect(all.map((entry) => entry.balanceAfter)).toEqual([45, 50, 40, 30, 20, 10]);
      expect([...sequences].sort((a, b) => b - a)).toEqual(sequences);

      const page = await ledger.statement(customer, {
        ...everything,
        beforeSequence: sequences[1] ?? 0,
        limit: 2,
      });
      expect(page.map((entry) => entry.balanceAfter)).toEqual([40, 30]);

      const debits = await ledger.statement(customer, {
        ...everything,
        types: [LedgerEntryType.DEBIT],
      });
      expect(debits.map((entry) => entry.points)).toEqual([-5]);
      const both = await ledger.statement(customer, {
        ...everything,
        types: [LedgerEntryType.DEBIT, LedgerEntryType.CREDIT],
      });
      expect(both).toHaveLength(6);

      const period = await ledger.statement(customer, {
        ...everything,
        from: minutes(1),
        to: minutes(3),
      });
      expect(period.map((entry) => entry.recordedAt)).toEqual([minutes(2), minutes(1)]);
    });
  });
}
