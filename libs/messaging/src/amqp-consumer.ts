import type { Channel, ConsumeMessage } from 'amqplib';
import type { AmqpConnection } from './connection';
import type { Disposition, MessageProcessor } from './consumer';
import type { MessagingLogger } from './logger';

/** Binds a `MessageProcessor` to a queue, on every (re)connection. */
export class AmqpConsumer {
  private channel: Channel | undefined;
  private consumerTag: string | undefined;
  private readonly inFlight = new Set<Promise<void>>();
  private stopped = false;

  constructor(
    connection: AmqpConnection,
    private readonly queue: string,
    private readonly processor: MessageProcessor,
    private readonly logger: MessagingLogger,
    prefetch = 10,
  ) {
    connection.onConnect(async (model) => {
      if (this.stopped) {
        return;
      }
      const channel = await model.createChannel();
      channel.on('error', () => undefined);
      channel.on('close', () => {
        if (this.channel === channel) {
          this.channel = undefined;
          connection.recycle(model);
        }
      });
      await channel.prefetch(prefetch);
      this.channel = channel;
      const { consumerTag } = await channel.consume(queue, (message) => {
        if (message !== null) {
          this.track(this.deliver(channel, message));
        }
      });
      this.consumerTag = consumerTag;
    });
  }

  /** Stops taking messages and waits for the ones being handled (graceful shutdown). */
  async stop(): Promise<void> {
    this.stopped = true;
    const channel = this.channel;
    if (channel !== undefined && this.consumerTag !== undefined) {
      await channel.cancel(this.consumerTag).catch(() => undefined);
    }
    await Promise.allSettled([...this.inFlight]);
  }

  private track(work: Promise<void>): void {
    this.inFlight.add(work);
    void work.finally(() => this.inFlight.delete(work));
  }

  private async deliver(channel: Channel, message: ConsumeMessage): Promise<void> {
    let disposition: Disposition;
    try {
      disposition = await this.processor.process({
        content: message.content,
        headers: message.properties.headers ?? {},
        messageId: message.properties.messageId as string | undefined,
        type: message.properties.type as string | undefined,
        correlationId: message.properties.correlationId as string | undefined,
      });
    } catch (error) {
      this.logger.error({ queue: this.queue, err: error }, 'message processing failed');
      disposition = 'requeue';
    }
    try {
      if (disposition === 'ack') {
        channel.ack(message);
      } else {
        channel.nack(message, false, true);
      }
    } catch (error) {
      // The channel closed meanwhile: the broker redelivers the message after the reconnection.
      this.logger.warn({ queue: this.queue, err: error }, 'could not settle the message');
    }
  }
}
