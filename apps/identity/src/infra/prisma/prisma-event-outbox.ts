import type { Outgoing } from '@mall/contracts';
import type { EventOutboxWriter } from '@mall/messaging';
import type { EventOutbox } from '../../application/ports';
import type { PrismaClient } from './generated/client';

export class PrismaEventOutbox implements EventOutbox {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly writer: EventOutboxWriter,
  ) {}

  async add(events: readonly Outgoing[]): Promise<void> {
    await this.prisma.$transaction((transaction) => this.writer.add(transaction, events));
  }
}
