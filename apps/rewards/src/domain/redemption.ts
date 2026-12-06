import { UnexpectedSagaMessageError } from './errors';
import type { Reward, RewardSnapshot } from './reward';

export const REDEMPTION_STATUSES = ['PENDING_DEBIT', 'ISSUED', 'FAILED'] as const;
export type RedemptionStatus = (typeof REDEMPTION_STATUSES)[number];

export const FAILURE_REASONS = ['INSUFFICIENT_BALANCE', 'TIMEOUT'] as const;
export type FailureReason = (typeof FAILURE_REASONS)[number];

/** FR-RW08 */
export const DEFAULT_DEBIT_TIMEOUT_MS = 60_000;

export interface RedemptionProps {
  id: string;
  customerId: string;
  reward: RewardSnapshot;
  idempotencyKey: string;
  status: RedemptionStatus;
  failureReason: FailureReason | null;
  voucherId: string | null;
  requestedAt: Date;
  /** FR-RW08: still pending after this instant, the redemption fails. */
  debitDeadline: Date;
  settledAt: Date | null;
  /** FR-RW08: the debit arrived after the timeout and `RedemptionCancelled` was published. */
  cancelledAt: Date | null;
}

/**
 * FR-RW05–08: the state of one redemption in the saga. It leaves `PENDING_DEBIT` once, to
 * `ISSUED` or `FAILED`; the repository saves a transition only while the stored status is still the
 * one it started from, so the consumer and the timeout job never both settle it.
 */
export class Redemption {
  private constructor(private props: RedemptionProps) {}

  static request(input: {
    id: string;
    customerId: string;
    reward: Reward;
    idempotencyKey: string;
    now: Date;
    timeoutMs: number;
  }): Redemption {
    return new Redemption({
      id: input.id,
      customerId: input.customerId,
      reward: input.reward.snapshot(),
      idempotencyKey: input.idempotencyKey,
      status: 'PENDING_DEBIT',
      failureReason: null,
      voucherId: null,
      requestedAt: input.now,
      debitDeadline: new Date(input.now.getTime() + input.timeoutMs),
      settledAt: null,
      cancelledAt: null,
    });
  }

  static restore(props: RedemptionProps): Redemption {
    return new Redemption({ ...props });
  }

  get id(): string {
    return this.props.id;
  }

  get customerId(): string {
    return this.props.customerId;
  }

  get rewardId(): string {
    return this.props.reward.rewardId;
  }

  get reward(): RewardSnapshot {
    return this.props.reward;
  }

  get status(): RedemptionStatus {
    return this.props.status;
  }

  get failureReason(): FailureReason | null {
    return this.props.failureReason;
  }

  /** FR-RW08: "more than 60 s": exactly at the deadline it is still waiting. */
  isOverdue(now: Date): boolean {
    return (
      this.props.status === 'PENDING_DEBIT' && now.getTime() > this.props.debitDeadline.getTime()
    );
  }

  /** FR-RW06 */
  issue(voucherId: string, now: Date): void {
    this.assertPending('a voucher can only be issued for a pending redemption');
    this.props = { ...this.props, status: 'ISSUED', voucherId, settledAt: now };
  }

  /** FR-RW07 FR-RW08 */
  fail(reason: FailureReason, now: Date): void {
    this.assertPending('only a pending redemption can fail');
    this.props = { ...this.props, status: 'FAILED', failureReason: reason, settledAt: now };
  }

  /**
   * FR-RW08: the points were debited after the redemption timed out. True the first time, when
   * `RedemptionCancelled` must be published; false when it already was.
   */
  cancelLateDebit(now: Date): boolean {
    if (this.props.status !== 'FAILED' || this.props.failureReason !== 'TIMEOUT') {
      throw new UnexpectedSagaMessageError(
        `a debit of redemption ${this.props.id} cannot arrive late while it is ${this.describe()}`,
      );
    }
    if (this.props.cancelledAt !== null) {
      return false;
    }
    this.props = { ...this.props, cancelledAt: now };
    return true;
  }

  toProps(): RedemptionProps {
    return { ...this.props };
  }

  private assertPending(reason: string): void {
    if (this.props.status !== 'PENDING_DEBIT') {
      throw new UnexpectedSagaMessageError(`${reason}, and ${this.props.id} is ${this.describe()}`);
    }
  }

  private describe(): string {
    return this.props.failureReason === null
      ? this.props.status
      : `${this.props.status} (${this.props.failureReason})`;
  }
}
