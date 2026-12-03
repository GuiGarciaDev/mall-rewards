/** Consecutive failures that cost nothing: typos should not slow anyone down. */
export const FREE_FAILURES = 3;
export const FIRST_DELAY_MS = 1_000;
export const MAX_DELAY_MS = 60_000;
/** A quiet period after which the failures are forgotten. */
export const FORGET_AFTER_MS = 15 * 60 * 1000;

export interface LoginThrottleProps {
  failures: number;
  nextAttemptAt: Date;
  expiresAt: Date;
}

export type LoginAttemptDecision =
  { allowed: true; claimed: LoginThrottle } | { allowed: false; retryAfterMs: number };

/**
 * The progressive delay of one login identifier (FR-ID11). Every attempt is counted before the
 * password is checked, as if it were going to fail, and a success clears the count. Counting
 * first is what keeps simultaneous attempts from all passing the same open slot.
 *
 * It never blocks the account: whoever waits for the delay gets their attempt evaluated.
 */
export class LoginThrottle {
  private constructor(private readonly props: LoginThrottleProps) {}

  static restore(props: LoginThrottleProps): LoginThrottle {
    return new LoginThrottle({ ...props });
  }

  /** Decides on an attempt at `now`, given the stored state, if any. */
  static attempt(stored: LoginThrottle | null, now: Date): LoginAttemptDecision {
    const current = stored?.isForgottenAt(now) === false ? stored : null;
    if (current !== null && now.getTime() < current.props.nextAttemptAt.getTime()) {
      return {
        allowed: false,
        retryAfterMs: current.props.nextAttemptAt.getTime() - now.getTime(),
      };
    }
    const failures = (current?.props.failures ?? 0) + 1;
    return {
      allowed: true,
      claimed: new LoginThrottle({
        failures,
        nextAttemptAt: new Date(now.getTime() + delayAfter(failures)),
        expiresAt: new Date(now.getTime() + FORGET_AFTER_MS),
      }),
    };
  }

  get failures(): number {
    return this.props.failures;
  }

  get nextAttemptAt(): Date {
    return this.props.nextAttemptAt;
  }

  get expiresAt(): Date {
    return this.props.expiresAt;
  }

  isForgottenAt(now: Date): boolean {
    return now.getTime() >= this.props.expiresAt.getTime();
  }

  toProps(): LoginThrottleProps {
    return { ...this.props };
  }
}

/** The wait after the given number of consecutive failures: 0, 0, 1 s, 2 s, 4 s … up to 60 s. */
export function delayAfter(failures: number): number {
  if (failures < FREE_FAILURES) {
    return 0;
  }
  return Math.min(FIRST_DELAY_MS * 2 ** (failures - FREE_FAILURES), MAX_DELAY_MS);
}
