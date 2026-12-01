import type { Clock } from '@mall/kernel';

export class FixedClock implements Clock {
  private current: number;

  constructor(initial: Date) {
    this.current = FixedClock.toTimestamp(initial);
  }

  now(): Date {
    return new Date(this.current);
  }

  advanceBy(milliseconds: number): void {
    if (milliseconds < 0) {
      throw new RangeError('FixedClock cannot advance by a negative amount; use set() instead');
    }
    this.current += milliseconds;
  }

  set(date: Date): void {
    this.current = FixedClock.toTimestamp(date);
  }

  private static toTimestamp(date: Date): number {
    const timestamp = date.getTime();
    if (Number.isNaN(timestamp)) {
      throw new RangeError('FixedClock requires a valid date');
    }
    return timestamp;
  }
}
