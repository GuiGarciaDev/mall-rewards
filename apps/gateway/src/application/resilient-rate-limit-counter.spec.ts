import { FixedClock } from '@mall/testing';
import { CircuitBreaker } from '../domain/circuit-breaker';
import type { WindowUsage } from '../domain/rate-limit';
import { InMemoryRateLimitCounter, RecordingLog } from '../../test/fakes';
import type { RateLimitCounter } from './ports';
import { ResilientRateLimitCounter } from './resilient-rate-limit-counter';

const MINUTE = 60_000;
const OPEN_MS = 5_000;

/** A shared store that can be switched off, counting every call it receives. */
class SwitchableCounter implements RateLimitCounter {
  calls = 0;
  down = false;
  private readonly store: InMemoryRateLimitCounter;

  constructor(clock: FixedClock) {
    this.store = new InMemoryRateLimitCounter(clock);
  }

  increment(key: string, windowMs: number): Promise<WindowUsage> {
    this.calls += 1;
    return this.down
      ? Promise.reject(new Error('redis timeout'))
      : this.store.increment(key, windowMs);
  }
}

describe('ResilientRateLimitCounter', () => {
  let clock: FixedClock;
  let shared: SwitchableCounter;
  let log: RecordingLog;
  let counter: ResilientRateLimitCounter;

  beforeEach(() => {
    clock = new FixedClock(new Date('2026-12-01T12:00:00.000Z'));
    shared = new SwitchableCounter(clock);
    log = new RecordingLog();
    counter = new ResilientRateLimitCounter(
      shared,
      new InMemoryRateLimitCounter(clock),
      new CircuitBreaker({ failureThreshold: 3, openDurationMs: OPEN_MS }, clock),
      log,
    );
  });

  const hit = (key = 'login:ip:10.0.0.1') => counter.increment(key, MINUTE);

  it('NFR-GW07: counts in the shared store while it answers', async () => {
    await hit();
    const usage = await hit();

    expect(usage.count).toBe(2);
    expect(shared.calls).toBe(2);
    expect(log.warnings).toEqual([]);
  });

  it('NFR-GW07: counts in memory when the shared store fails, so the limit still holds', async () => {
    shared.down = true;

    const counts = [];
    for (let i = 0; i < 11; i += 1) {
      counts.push((await hit()).count);
    }

    expect(counts).toEqual(Array.from({ length: 11 }, (_, i) => i + 1));
    expect(log.warnings[0]).toMatchObject({
      message: 'rate limit store unavailable, counting in memory',
      context: { err: expect.objectContaining({ message: 'redis timeout' }) },
    });
  });

  it('NFR-GW07: stops calling the shared store once the circuit opens', async () => {
    shared.down = true;

    for (let i = 0; i < 10; i += 1) {
      await hit();
    }

    expect(shared.calls).toBe(3);
    expect(log.warnings).toHaveLength(3);
  });

  it('NFR-GW07: tries the shared store again once the open time passes, and stays on it if it answers', async () => {
    shared.down = true;
    for (let i = 0; i < 3; i += 1) {
      await hit();
    }
    shared.down = false;

    clock.advanceBy(OPEN_MS - 1);
    await hit();
    const callsWhileOpen = shared.calls;
    clock.advanceBy(1);
    const probe = await hit();
    await hit();

    expect(callsWhileOpen).toBe(3);
    expect(probe.count).toBe(1);
    expect(shared.calls).toBe(5);
  });

  it('NFR-GW07: a failed probe keeps counting in memory and opens the circuit again', async () => {
    shared.down = true;
    for (let i = 0; i < 3; i += 1) {
      await hit();
    }

    clock.advanceBy(OPEN_MS);
    const probe = await hit();
    await hit();

    expect(probe.count).toBe(4);
    expect(shared.calls).toBe(4);
  });

  it('NFR-GW07: sends a single probe when requests arrive together', async () => {
    shared.down = true;
    for (let i = 0; i < 3; i += 1) {
      await hit();
    }
    shared.down = false;
    clock.advanceBy(OPEN_MS);

    await Promise.all(Array.from({ length: 5 }, () => hit()));

    expect(shared.calls).toBe(4);
  });
});
