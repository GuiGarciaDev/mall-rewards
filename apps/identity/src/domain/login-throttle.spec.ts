import {
  delayAfter,
  FORGET_AFTER_MS,
  type LoginAttemptDecision,
  LoginThrottle,
  MAX_DELAY_MS,
} from './login-throttle';

const NOW = new Date('2026-12-01T12:00:00.000Z');

function at(offsetMs: number): Date {
  return new Date(NOW.getTime() + offsetMs);
}

function claimed(decision: LoginAttemptDecision): LoginThrottle {
  if (!decision.allowed) {
    throw new Error(
      `expected the attempt to be allowed, retry after ${String(decision.retryAfterMs)}`,
    );
  }
  return decision.claimed;
}

/** `count` failures, each made as soon as the delay of the previous one allowed. */
function failedTimes(count: number): LoginThrottle {
  let state: LoginThrottle | null = null;
  let now = NOW;
  for (let failure = 0; failure < count; failure += 1) {
    state = claimed(LoginThrottle.attempt(state, now));
    now = state.nextAttemptAt;
  }
  return state as LoginThrottle;
}

describe('delayAfter', () => {
  it.each([
    [0, 0],
    [1, 0],
    [2, 0],
    [3, 1_000],
    [4, 2_000],
    [5, 4_000],
    [8, 32_000],
    [9, 60_000],
    [10, 60_000],
    [1_000, 60_000],
  ])('FR-ID11: after %i consecutive failures the next attempt waits %i ms', (failures, delay) => {
    expect(delayAfter(failures)).toBe(delay);
  });

  it('FR-ID11: the cap is a minute', () => {
    expect(MAX_DELAY_MS).toBe(60_000);
  });
});

describe('LoginThrottle', () => {
  it('FR-ID11: the first attempt is allowed and counted, with no wait and forgotten after 15 minutes', () => {
    expect(claimed(LoginThrottle.attempt(null, NOW)).toProps()).toEqual({
      failures: 1,
      nextAttemptAt: NOW,
      expiresAt: at(FORGET_AFTER_MS),
    });
    expect(FORGET_AFTER_MS).toBe(15 * 60 * 1000);
  });

  it('FR-ID11: three failures in a row cost nothing; the third makes the next attempt wait 1 s', () => {
    const afterTwo = failedTimes(2);
    const afterThree = claimed(LoginThrottle.attempt(afterTwo, NOW));

    expect(afterTwo.nextAttemptAt).toEqual(NOW);
    expect(afterThree.toProps()).toMatchObject({ failures: 3, nextAttemptAt: at(1_000) });
  });

  it('FR-ID11: an attempt 1 ms before the wait ends is refused without being counted', () => {
    const state = failedTimes(3);

    const decision = LoginThrottle.attempt(state, new Date(state.nextAttemptAt.getTime() - 1));

    expect(decision).toEqual({ allowed: false, retryAfterMs: 1 });
  });

  it('FR-ID11: an attempt exactly when the wait ends is allowed and doubles the next wait', () => {
    const state = failedTimes(3);

    const next = claimed(LoginThrottle.attempt(state, state.nextAttemptAt));

    expect(next.failures).toBe(4);
    expect(next.nextAttemptAt.getTime() - state.nextAttemptAt.getTime()).toBe(2_000);
  });

  it('FR-ID11: reports the whole wait to an attempt made right after a failure', () => {
    const state = failedTimes(5);
    const failedAt = new Date(state.nextAttemptAt.getTime() - 4_000);

    expect(LoginThrottle.attempt(state, failedAt)).toEqual({ allowed: false, retryAfterMs: 4_000 });
  });

  it('FR-ID11: never waits more than a minute, however many failures', () => {
    const state = failedTimes(30);
    const failedAt = new Date(state.nextAttemptAt.getTime() - MAX_DELAY_MS);

    expect(state.failures).toBe(30);
    expect(LoginThrottle.attempt(state, failedAt)).toEqual({
      allowed: false,
      retryAfterMs: MAX_DELAY_MS,
    });
  });

  it('FR-ID11: forgets the failures 15 minutes after the last counted attempt, not 1 ms before', () => {
    const state = claimed(LoginThrottle.attempt(failedTimes(8), at(10 * 60_000)));
    const lastAttempt = at(10 * 60_000);

    const justBefore = claimed(
      LoginThrottle.attempt(state, new Date(lastAttempt.getTime() + FORGET_AFTER_MS - 1)),
    );
    const forgotten = claimed(
      LoginThrottle.attempt(state, new Date(lastAttempt.getTime() + FORGET_AFTER_MS)),
    );

    expect(state.isForgottenAt(new Date(lastAttempt.getTime() + FORGET_AFTER_MS - 1))).toBe(false);
    expect(justBefore.failures).toBe(10);
    expect(forgotten.failures).toBe(1);
  });

  it('restores from props without sharing them', () => {
    const props = failedTimes(4).toProps();
    const restored = LoginThrottle.restore(props);
    props.failures = 99;

    expect(restored.failures).toBe(4);
    expect(restored.expiresAt).toEqual(props.expiresAt);
  });
});
