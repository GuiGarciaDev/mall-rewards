import {
  type AmqpConnection,
  BrokerUnavailableError,
  DEAD_LETTER_REASON_HEADER,
  deadLetterQueueOf,
  DEFAULT_EXCHANGE,
  DELAY_COUNT_HEADER,
  type MessagePublisher,
} from '@mall/messaging';
import type { Channel, ChannelModel } from 'amqplib';
import type { ValidationDeadLetters } from '../../application/ports';
import { VALIDATION_QUEUE } from './topology';

const DEAD_LETTERS = deadLetterQueueOf(VALIDATION_QUEUE);
// Reset on the way back, so a reprocessed message gets its whole retry budget again.
const DROPPED_HEADERS = new Set([DEAD_LETTER_REASON_HEADER, DELAY_COUNT_HEADER]);

/**
 * FR-PU15. Each message is acknowledged in the DLQ only after the broker confirmed its copy in the
 * validation queue: a failure in between leaves it in the DLQ, possibly also copied, and the inbox
 * of the worker absorbs the duplicate.
 */
export class RabbitValidationDeadLetters implements ValidationDeadLetters {
  private model: ChannelModel | null = null;

  constructor(
    private readonly connection: AmqpConnection,
    private readonly publisher: MessagePublisher,
  ) {
    connection.onConnect((model) => {
      this.model = model;
      return Promise.resolve();
    });
  }

  count(): Promise<number> {
    return this.withChannel(
      async (channel) => (await channel.checkQueue(DEAD_LETTERS)).messageCount,
    );
  }

  reprocess(limit: number): Promise<number> {
    return this.withChannel(async (channel) => {
      let moved = 0;
      while (moved < limit) {
        const message = await channel.get(DEAD_LETTERS, { noAck: false });
        if (message === false) {
          break;
        }
        try {
          const { properties } = message;
          await this.publisher.publish({
            exchange: DEFAULT_EXCHANGE,
            routingKey: VALIDATION_QUEUE,
            body: message.content,
            messageId: String(properties.messageId),
            type: String(properties.type),
            ...(typeof properties.correlationId === 'string'
              ? { correlationId: properties.correlationId }
              : {}),
            headers: keptHeaders(properties.headers ?? {}),
          });
        } catch (error) {
          channel.nack(message, false, true);
          throw error;
        }
        channel.ack(message);
        moved += 1;
      }
      return moved;
    });
  }

  private async withChannel<T>(work: (channel: Channel) => Promise<T>): Promise<T> {
    if (this.model === null || !this.connection.connected) {
      throw new BrokerUnavailableError();
    }
    const channel = await this.model.createChannel();
    try {
      return await work(channel);
    } finally {
      await channel.close().catch(() => undefined);
    }
  }
}

function keptHeaders(headers: Record<string, unknown>): Record<string, string | number> {
  const kept: Record<string, string | number> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (
      !DROPPED_HEADERS.has(name) &&
      !name.startsWith('x-death') &&
      (typeof value === 'string' || typeof value === 'number')
    ) {
      kept[name] = value;
    }
  }
  return kept;
}
