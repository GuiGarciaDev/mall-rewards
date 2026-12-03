import type { Clock } from '@mall/kernel';

export interface CircuitBreakerSettings {
  failureThreshold: number;
  openDurationMs: number;
}

export type CircuitState = 'closed' | 'open' | 'half-open';

export type CircuitPermit = { allowed: true } | { allowed: false; retryAfterMs: number };

/**
 * Opens after `failureThreshold` consecutive failures. Once `openDurationMs` has passed, a single
 * probe request goes through: its success closes the circuit and its failure opens it again.
 */
export class CircuitBreaker {
  private currentState: CircuitState = 'closed';
  private consecutiveFailures = 0;
  private openedAt = 0;

  constructor(
    private readonly settings: CircuitBreakerSettings,
    private readonly clock: Clock,
  ) {}

  get state(): CircuitState {
    return this.currentState;
  }

  acquire(): CircuitPermit {
    if (this.currentState === 'closed') {
      return { allowed: true };
    }
    if (this.currentState === 'half-open') {
      return { allowed: false, retryAfterMs: 0 };
    }

    const elapsed = this.clock.now().getTime() - this.openedAt;
    if (elapsed < this.settings.openDurationMs) {
      return { allowed: false, retryAfterMs: this.settings.openDurationMs - elapsed };
    }
    this.currentState = 'half-open';
    return { allowed: true };
  }

  recordSuccess(): void {
    this.currentState = 'closed';
    this.consecutiveFailures = 0;
  }

  recordFailure(): void {
    // Only a success resets the count, so a failed probe is always past the threshold.
    this.consecutiveFailures += 1;
    if (this.consecutiveFailures >= this.settings.failureThreshold) {
      this.currentState = 'open';
      this.openedAt = this.clock.now().getTime();
    }
  }
}
