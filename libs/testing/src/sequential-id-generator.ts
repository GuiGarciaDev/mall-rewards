import type { IdGenerator } from '@mall/kernel';

export class SequentialIdGenerator implements IdGenerator {
  private sequence = 0;

  generate(): string {
    this.sequence += 1;
    return `00000000-0000-4000-8000-${this.sequence.toString(16).padStart(12, '0')}`;
  }
}
