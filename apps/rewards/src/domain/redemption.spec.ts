import { UnexpectedSagaMessageError } from './errors';
import { DEFAULT_DEBIT_TIMEOUT_MS, Redemption } from './redemption';
import { Reward } from './reward';

const NOW = new Date('2026-12-10T12:00:00.000Z');
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs);
const CUSTOMER = '00000000-0000-4000-8000-0000000000c1';
const KEY = '00000000-0000-4000-8000-00000000000e';

function aReward(): Reward {
  return Reward.create({
    id: 'reward-1',
    title: 'Cinema for two',
    description: '',
    details: { type: 'CINEMA', tickets: 2 },
    pointsCost: 800,
    stock: 5,
    displayFrom: at(-1),
    displayUntil: null,
    fundedBy: 'MALL',
    createdBy: 'admin',
    now: NOW,
  });
}

function pending(): Redemption {
  return Redemption.request({
    id: 'redemption-1',
    customerId: CUSTOMER,
    reward: aReward(),
    idempotencyKey: KEY,
    now: NOW,
    timeoutMs: DEFAULT_DEBIT_TIMEOUT_MS,
  });
}

function failed(reason: 'TIMEOUT' | 'INSUFFICIENT_BALANCE'): Redemption {
  const redemption = pending();
  redemption.fail(reason, at(1_000));
  return redemption;
}

describe('Redemption', () => {
  it('FR-RW05: a request waits for the debit with a snapshot of the reward and a deadline', () => {
    expect(pending().toProps()).toEqual({
      id: 'redemption-1',
      customerId: CUSTOMER,
      reward: {
        rewardId: 'reward-1',
        title: 'Cinema for two',
        details: { type: 'CINEMA', tickets: 2 },
        fundedBy: 'MALL',
        pointsCost: 800,
      },
      idempotencyKey: KEY,
      status: 'PENDING_DEBIT',
      failureReason: null,
      voucherId: null,
      requestedAt: NOW,
      debitDeadline: at(60_000),
      settledAt: null,
      cancelledAt: null,
    });
    expect(pending()).toMatchObject({
      id: 'redemption-1',
      customerId: CUSTOMER,
      rewardId: 'reward-1',
      status: 'PENDING_DEBIT',
      failureReason: null,
    });
  });

  it('FR-RW08: is overdue only after more than 60 s pending', () => {
    expect(DEFAULT_DEBIT_TIMEOUT_MS).toBe(60_000);
    const redemption = pending();
    expect(redemption.isOverdue(at(59_999))).toBe(false);
    expect(redemption.isOverdue(at(60_000))).toBe(false);
    expect(redemption.isOverdue(at(60_001))).toBe(true);
  });

  it('FR-RW08: a settled redemption is never overdue', () => {
    const issued = pending();
    issued.issue('voucher-1', at(1));
    expect(issued.isOverdue(at(120_000))).toBe(false);
    expect(failed('INSUFFICIENT_BALANCE').isOverdue(at(120_000))).toBe(false);
  });

  it('FR-RW06: a pending redemption is issued with its voucher', () => {
    const redemption = pending();
    redemption.issue('voucher-1', at(2_000));
    expect(redemption.toProps()).toMatchObject({
      status: 'ISSUED',
      voucherId: 'voucher-1',
      settledAt: at(2_000),
      failureReason: null,
    });
  });

  it('FR-RW07: a pending redemption fails with its reason', () => {
    expect(failed('INSUFFICIENT_BALANCE').toProps()).toMatchObject({
      status: 'FAILED',
      failureReason: 'INSUFFICIENT_BALANCE',
      settledAt: at(1_000),
      voucherId: null,
    });
    expect(failed('INSUFFICIENT_BALANCE').failureReason).toBe('INSUFFICIENT_BALANCE');
  });

  it('FR-RW05: a settled redemption is never settled again', () => {
    const issued = pending();
    issued.issue('voucher-1', at(1));
    expect(() => {
      issued.issue('voucher-2', at(2));
    }).toThrow(
      new UnexpectedSagaMessageError(
        'a voucher can only be issued for a pending redemption, and redemption-1 is ISSUED',
      ),
    );
    expect(() => {
      issued.fail('TIMEOUT', at(2));
    }).toThrow(
      new UnexpectedSagaMessageError(
        'only a pending redemption can fail, and redemption-1 is ISSUED',
      ),
    );
    expect(() => {
      failed('TIMEOUT').issue('voucher-1', at(2));
    }).toThrow(
      new UnexpectedSagaMessageError(
        'a voucher can only be issued for a pending redemption, and redemption-1 is FAILED (TIMEOUT)',
      ),
    );
    expect(issued.toProps()).toMatchObject({ status: 'ISSUED', voucherId: 'voucher-1' });
  });

  it('FR-RW08: a debit after the timeout cancels the redemption once', () => {
    const redemption = failed('TIMEOUT');
    expect(redemption.cancelLateDebit(at(90_000))).toBe(true);
    expect(redemption.toProps()).toMatchObject({
      status: 'FAILED',
      failureReason: 'TIMEOUT',
      cancelledAt: at(90_000),
    });
    expect(redemption.cancelLateDebit(at(95_000))).toBe(false);
    expect(redemption.toProps().cancelledAt).toEqual(at(90_000));
  });

  it('FR-RW08: only a redemption that timed out can have a late debit', () => {
    const issued = pending();
    issued.issue('voucher-1', at(1));
    for (const [redemption, state] of [
      [pending(), 'PENDING_DEBIT'],
      [issued, 'ISSUED'],
      [failed('INSUFFICIENT_BALANCE'), 'FAILED (INSUFFICIENT_BALANCE)'],
    ] as const) {
      expect(() => redemption.cancelLateDebit(at(90_000))).toThrow(
        new UnexpectedSagaMessageError(
          `a debit of redemption redemption-1 cannot arrive late while it is ${state}`,
        ),
      );
    }
  });

  it('toProps and restore are copies', () => {
    const redemption = pending();
    const restored = Redemption.restore(redemption.toProps());
    restored.issue('voucher-1', at(1));
    expect(redemption.status).toBe('PENDING_DEBIT');
  });
});
