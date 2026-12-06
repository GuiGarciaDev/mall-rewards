import type { Channel, ConsumeMessage } from 'amqplib';
import type { AmqpConnection } from './connection';
import type { Disposition, MessageProcessor } from './consumer';
import type { MessagingLogger } from './logger';
import { contextOf, inMessageSpan } from './trace-context';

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
    const headers = message.properties.headers ?? {};
    const messageId = message.properties.messageId as string | undefined;
    const type = message.properties.type as string | undefined;
    const correlationId = message.properties.correlationId as string | undefined;
    const disposition = await inMessageSpan(
      {
        name: `${this.queue} process`,
        kind: 'consumer',
        parent: contextOf(headers),
        attributes: {
          'messaging.operation.type': 'process',
          'messaging.destination.name': this.queue,
          'messaging.message.id': messageId ?? '',
          'mall.message_type': type ?? '',
          'mall.correlation_id': correlationId ?? '',
          'mall.redelivered': message.fields.redelivered,
        },
      },
      async (_trace, span) => {
        let outcome: Disposition;
        try {
          outcome = await this.processor.process({
            content: message.content,
            headers,
            messageId,
            type,
            correlationId,
          });
        } catch (error) {
          this.logger.error({ queue: this.queue, err: error }, 'message processing failed');
          outcome = 'requeue';
        }
        span.setAttribute('mall.disposition', outcome);
        return outcome;
      },
    );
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
