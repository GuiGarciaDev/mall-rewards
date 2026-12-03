import type { RateLimitCounter } from '../../src/application/ports';

export interface RateLimitCounterHarness {
  counter: () => RateLimitCounter;
  /** Makes the window of `key` end, the way time passing would. */
  endWindow: (key: string) => Promise<void>;
}

export function rateLimitCounterContract(name: string, harness: () => RateLimitCounterHarness) {
  describe(`${name} (rate limit counter contract)`, () => {
    let subject: RateLimitCounterHarness;

    beforeEach(() => {
      subject = harness();
    });

    it('NFR-GW01: starts a window on the first hit, lasting the whole window', async () => {
      const usage = await subject.counter().increment('first', 60_000);

      expect(usage.count).toBe(1);
      expect(usage.resetInMs).toBeLessThanOrEqual(60_000);
      expect(usage.resetInMs).toBeGreaterThan(59_000);
    });

    it('NFR-GW01: counts the following hits inside the same window without extending it', async () => {
      const counter = subject.counter();
      await counter.increment('same', 60_000);
      await counter.increment('same', 60_000);
      const third = await counter.increment('same', 60_000);

      expect(third.count).toBe(3);
      expect(third.resetInMs).toBeLessThanOrEqual(60_000);
    });

    it('NFR-GW01: keeps every key apart', async () => {
      const counter = subject.counter();
      await counter.increment('a', 60_000);
      await counter.increment('a', 60_000);

      expect((await counter.increment('b', 60_000)).count).toBe(1);
    });

    it('NFR-GW01: starts over once the window ends', async () => {
      const counter = subject.counter();
      await counter.increment('expiring', 200);
      await counter.increment('expiring', 200);

      await subject.endWindow('expiring');

      expect((await counter.increment('expiring', 200)).count).toBe(1);
    });

    it('NFR-GW01: gives each of 50 simultaneous hits its own count', async () => {
      const counter = subject.counter();

      const usages = await Promise.all(
        Array.from({ length: 50 }, () => counter.increment('concurrent', 60_000)),
      );

      expect(usages.map((usage) => usage.count).sort((a, b) => a - b)).toEqual(
        Array.from({ length: 50 }, (_, i) => i + 1),
      );
    });
  });
}
