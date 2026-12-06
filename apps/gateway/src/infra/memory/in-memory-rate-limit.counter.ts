import type { Clock } from '@mall/kernel';
import type { RateLimitCounter } from '../../application/ports';
import type { WindowUsage } from '../../domain/rate-limit';

export interface InMemoryRateLimitSettings {
  maxEntries: number;
  sweepIntervalMs: number;
}

export const DEFAULT_IN_MEMORY_RATE_LIMIT_SETTINGS: InMemoryRateLimitSettings = {
  maxEntries: 100_000,
  sweepIntervalMs: 60_000,
};

/**
 * Counts on its own, per gateway instance: the fallback while Redis is unavailable. Its memory is
 * bounded: a window is dropped once it ends (its count no longer matters to the rule), and past
 * `maxEntries` the oldest window goes first, so a flood of distinct clients costs a few extra
 * attempts instead of the process.
 */
export class InMemoryRateLimitCounter implements RateLimitCounter {
  // A Map iterates in insertion order and a restarted window is reinserted, so the first entry
  // is always the oldest window.
  private readonly windows = new Map<string, { count: number; endsAt: number }>();
  private nextSweepAt: number;

  constructor(
    private readonly clock: Clock,
    private readonly settings: InMemoryRateLimitSettings = DEFAULT_IN_MEMORY_RATE_LIMIT_SETTINGS,
  ) {
    this.nextSweepAt = clock.now().getTime() + settings.sweepIntervalMs;
  }

  get size(): number {
    return this.windows.size;
  }

  increment(key: string, windowMs: number): Promise<WindowUsage> {
    const now = this.clock.now().getTime();
    this.sweepIfDue(now);

    const current = this.windows.get(key);
    if (current !== undefined && current.endsAt > now) {
      current.count += 1;
      return Promise.resolve({ count: current.count, resetInMs: current.endsAt - now });
    }

    this.windows.delete(key);
    if (this.windows.size >= this.settings.maxEntries) {
      const [oldest] = this.windows.keys();
      this.windows.delete(oldest as string);
    }
    this.windows.set(key, { count: 1, endsAt: now + windowMs });
    return Promise.resolve({ count: 1, resetInMs: windowMs });
  }

  private sweepIfDue(now: number): void {
    if (now < this.nextSweepAt) {
      return;
    }
    this.nextSweepAt = now + this.settings.sweepIntervalMs;
    for (const [key, window] of this.windows) {
      if (window.endsAt <= now) {
        this.windows.delete(key);
      }
    }
  }
}
