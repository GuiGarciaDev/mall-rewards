import { CircuitBreaker } from './circuit-breaker';
import type { Clock } from './clock';

// @mall/testing depends on this library, so its FixedClock cannot be used here.
class FixedClock implements Clock {
  constructor(private current: Date) {}

  now(): Date {
    return this.current;
  }

  advanceBy(milliseconds: number): void {
    this.current = new Date(this.current.getTime() + milliseconds);
  }
}

const settings = { failureThreshold: 3, openDurationMs: 30_000 };

function openBreaker(clock: FixedClock): CircuitBreaker {
  const breaker = new CircuitBreaker(settings, clock);
  for (let i = 0; i < settings.failureThreshold; i += 1) {
    breaker.recordFailure();
  }
  return breaker;
}

describe('CircuitBreaker', () => {
  let clock: FixedClock;

  beforeEach(() => {
    clock = new FixedClock(new Date('2026-12-01T12:00:00.000Z'));
  });

  it('NFR-GW02: starts closed and lets requests through', () => {
    const breaker = new CircuitBreaker(settings, clock);

    expect(breaker.state).toBe('closed');
    expect(breaker.acquire()).toEqual({ allowed: true });
  });

  it('NFR-GW02: stays closed after one failure less than the threshold', () => {
    const breaker = new CircuitBreaker(settings, clock);
    breaker.recordFailure();
    breaker.recordFailure();

    expect(breaker.state).toBe('closed');
    expect(breaker.acquire()).toEqual({ allowed: true });
  });

  it('NFR-GW02: opens on the failure that reaches the threshold and rejects requests', () => {
    const breaker = openBreaker(clock);

    expect(breaker.state).toBe('open');
    expect(breaker.acquire()).toEqual({ allowed: false, retryAfterMs: 30_000 });
  });

  it('NFR-GW02: counts only consecutive failures', () => {
    const breaker = new CircuitBreaker(settings, clock);
    breaker.recordFailure();
    breaker.recordFailure();
    breaker.recordSuccess();
    breaker.recordFailure();
    breaker.recordFailure();

    expect(breaker.state).toBe('closed');
  });

  it('NFR-GW02: reports the remaining open time', () => {
    const breaker = openBreaker(clock);
    clock.advanceBy(29_999);

    expect(breaker.acquire()).toEqual({ allowed: false, retryAfterMs: 1 });
    expect(breaker.state).toBe('open');
  });

  it('NFR-GW02: lets a single probe through once the open duration has passed', () => {
    const breaker = openBreaker(clock);
    clock.advanceBy(30_000);

    expect(breaker.acquire()).toEqual({ allowed: true });
    expect(breaker.state).toBe('half-open');
    expect(breaker.acquire()).toEqual({ allowed: false, retryAfterMs: 0 });
  });

  it('NFR-GW02: closes when the probe succeeds', () => {
    const breaker = openBreaker(clock);
    clock.advanceBy(30_000);
    breaker.acquire();

    breaker.recordSuccess();

    expect(breaker.state).toBe('closed');
    expect(breaker.acquire()).toEqual({ allowed: true });
  });

  it('NFR-GW02: reopens for a full period when the probe fails', () => {
    const breaker = openBreaker(clock);
    clock.advanceBy(30_000);
    breaker.acquire();

    breaker.recordFailure();
    clock.advanceBy(29_999);

    expect(breaker.state).toBe('open');
    expect(breaker.acquire()).toEqual({ allowed: false, retryAfterMs: 1 });
  });

  it('NFR-GW02: needs the full threshold again after recovering', () => {
    const breaker = openBreaker(clock);
    clock.advanceBy(30_000);
    breaker.acquire();
    breaker.recordSuccess();

    breaker.recordFailure();
    breaker.recordFailure();

    expect(breaker.state).toBe('closed');
    breaker.recordFailure();
    expect(breaker.state).toBe('open');
  });
});
