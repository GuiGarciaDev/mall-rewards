import type { CircuitBreaker } from '../domain/circuit-breaker';
import type { WindowUsage } from '../domain/rate-limit';
import type { RateLimitCounter, WarningLog } from './ports';

/**
 * Counts in the shared store (Redis) and, while it fails, in this instance's memory. The breaker
 * stops a hanging store from costing every request its command timeout: once open, requests are
 * counted locally without waiting on it.
 */
export class ResilientRateLimitCounter implements RateLimitCounter {
  constructor(
    private readonly shared: RateLimitCounter,
    private readonly local: RateLimitCounter,
    private readonly breaker: CircuitBreaker,
    private readonly log: WarningLog,
  ) {}

  async increment(key: string, windowMs: number): Promise<WindowUsage> {
    if (this.breaker.acquire().allowed) {
      try {
        const usage = await this.shared.increment(key, windowMs);
        this.breaker.recordSuccess();
        return usage;
      } catch (error) {
        this.breaker.recordFailure();
        this.log.warn({ err: error }, 'rate limit store unavailable, counting in memory');
      }
    }
    return this.local.increment(key, windowMs);
  }
}
