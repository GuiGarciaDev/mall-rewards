import { FixedClock } from '@mall/testing';
import { InMemoryRateLimitCounter } from './in-memory-rate-limit.counter';

const MINUTE = 60_000;

describe('InMemoryRateLimitCounter', () => {
  let clock: FixedClock;

  beforeEach(() => {
    clock = new FixedClock(new Date('2026-12-01T12:00:00.000Z'));
  });

  describe('periodic sweep', () => {
    const counter = () =>
      new InMemoryRateLimitCounter(clock, { maxEntries: 100, sweepIntervalMs: MINUTE });

    it('NFR-GW07: drops the windows that ended once the sweep interval has passed', async () => {
      const subject = counter();
      await subject.increment('a', MINUTE);
      await subject.increment('b', MINUTE);

      clock.advanceBy(MINUTE);
      await subject.increment('c', MINUTE);

      expect(subject.size).toBe(1);
    });

    it('NFR-GW07: does not sweep before the interval, nor drop windows still running', async () => {
      const subject = counter();
      await subject.increment('short', 1_000);
      await subject.increment('long', 10 * MINUTE);

      clock.advanceBy(MINUTE - 1);
      await subject.increment('c', MINUTE);
      const beforeInterval = subject.size;
      clock.advanceBy(1);
      await subject.increment('d', MINUTE);

      expect(beforeInterval).toBe(3);
      expect(subject.size).toBe(3);
      expect((await subject.increment('long', 10 * MINUTE)).count).toBe(2);
    });

    it('NFR-GW07: schedules the first sweep one interval after the counter starts', async () => {
      const subject = counter();
      clock.advanceBy(MINUTE / 2);
      await subject.increment('a', 1_000);

      clock.advanceBy(MINUTE / 2);
      await subject.increment('b', MINUTE);

      expect(subject.size).toBe(1);
    });

    it('NFR-GW07: sweeps again one interval after the previous sweep', async () => {
      const subject = counter();
      await subject.increment('a', 1_000);
      clock.advanceBy(MINUTE);
      await subject.increment('b', 1_000);
      clock.advanceBy(MINUTE - 1);
      await subject.increment('c', 1_000);
      const beforeSecondSweep = subject.size;
      clock.advanceBy(1);
      await subject.increment('d', 1_000);

      expect(beforeSecondSweep).toBe(2);
      expect(subject.size).toBe(2);
    });
  });

  describe('entry cap', () => {
    it('NFR-GW07: restarting an ended window does not cost another client its window', async () => {
      const subject = new InMemoryRateLimitCounter(clock, {
        maxEntries: 3,
        sweepIntervalMs: 10 * MINUTE,
      });
      await subject.increment('x', MINUTE);
      await subject.increment('a', 1_000);
      await subject.increment('b', MINUTE);
      clock.advanceBy(1_000);

      await subject.increment('a', MINUTE);

      expect((await subject.increment('x', MINUTE)).count).toBe(2);
    });

    it('NFR-GW07: holds at most maxEntries, dropping the oldest window', async () => {
      const subject = new InMemoryRateLimitCounter(clock, {
        maxEntries: 3,
        sweepIntervalMs: MINUTE,
      });
      await subject.increment('a', MINUTE);
      await subject.increment('b', MINUTE);
      await subject.increment('c', MINUTE);
      await subject.increment('c', MINUTE);

      await subject.increment('d', MINUTE);

      expect(subject.size).toBe(3);
      expect((await subject.increment('c', MINUTE)).count).toBe(3);
      expect((await subject.increment('a', MINUTE)).count).toBe(1);
    });

    it('NFR-GW07: does not drop anything to count a key it already holds', async () => {
      const subject = new InMemoryRateLimitCounter(clock, {
        maxEntries: 2,
        sweepIntervalMs: MINUTE,
      });
      await subject.increment('a', MINUTE);
      await subject.increment('b', MINUTE);

      await subject.increment('b', MINUTE);

      expect(subject.size).toBe(2);
      expect((await subject.increment('a', MINUTE)).count).toBe(2);
    });

    it('NFR-GW07: a window that starts again counts as the newest', async () => {
      const subject = new InMemoryRateLimitCounter(clock, {
        maxEntries: 2,
        sweepIntervalMs: 10 * MINUTE,
      });
      await subject.increment('a', 1_000);
      await subject.increment('b', MINUTE);
      clock.advanceBy(1_000);
      await subject.increment('a', MINUTE);

      await subject.increment('c', MINUTE);

      expect((await subject.increment('a', MINUTE)).count).toBe(2);
      expect((await subject.increment('b', MINUTE)).count).toBe(1);
    });
  });
});
