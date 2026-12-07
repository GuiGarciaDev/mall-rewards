import type { Logger } from '@mall/logger';
import type { BackgroundWorker } from '@mall/messaging';
import type { ExpireOverdueRedemptions } from '../application/redemptions';
import type { RedemptionOutcomes } from './redemption-metrics';

export interface TimeoutJobSettings {
  intervalMs: number;
  batchSize: number;
}

/**
 * FR-RW08: looks for overdue redemptions every interval. Every instance runs it; the conditional
 * transition lets only one of them fail a redemption.
 */
export class RedemptionTimeoutJob implements BackgroundWorker {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<unknown> | undefined;
  private stopped = true;

  constructor(
    private readonly expire: ExpireOverdueRedemptions,
    private readonly logger: Logger,
    private readonly settings: TimeoutJobSettings,
    private readonly outcomes: RedemptionOutcomes,
  ) {}

  start(): void {
    if (!this.stopped) {
      return;
    }
    this.stopped = false;
    this.schedule(this.settings.intervalMs);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.running?.catch(() => undefined);
  }

  private schedule(delayMs: number): void {
    this.timer = setTimeout(() => {
      this.running = this.tick();
    }, delayMs);
    this.timer.unref();
  }

  private async tick(): Promise<void> {
    let expired = 0;
    try {
      expired = await this.expire.execute({ limit: this.settings.batchSize });
      if (expired > 0) {
        this.outcomes.record('timeout', expired);
        this.logger.info({ expired }, 'overdue redemptions failed and their stock returned');
      }
    } catch (error) {
      this.logger.warn({ err: error }, 'redemption timeout sweep failed');
    }
    if (!this.stopped) {
      this.schedule(expired >= this.settings.batchSize ? 0 : this.settings.intervalMs);
    }
  }
}
