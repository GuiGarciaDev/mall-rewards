import type { ConfirmChannel } from 'amqplib';
import type { AmqpConnection } from './connection';
import { inMessageSpan, publishParent } from './trace-context';

export interface OutgoingMessage {
  exchange: string;
  routingKey: string;
  body: Buffer;
  messageId: string;
  type: string;
  correlationId?: string;
  headers?: Readonly<Record<string, string | number>>;
  /** Milliseconds the message may wait in a queue before it expires (or, in a delay queue, returns). */
  expirationMs?: number;
}

export interface MessagePublisher {
  /** Resolves once the broker confirmed the message; rejects otherwise. */
  publish(message: OutgoingMessage): Promise<void>;
}

export class BrokerUnavailableError extends Error {
  constructor(options?: ErrorOptions) {
    super('The message broker is unavailable.', options);
    this.name = 'BrokerUnavailableError';
  }
}

export class PublishNotConfirmedError extends Error {
  constructor(reason: string, options?: ErrorOptions) {
    super(`The broker did not confirm the message: ${reason}.`, options);
    this.name = 'PublishNotConfirmedError';
  }
}

const DEFAULT_CONFIRM_TIMEOUT_MS = 5_000;

/** Publishes on a confirm channel (publisher confirms): a message counts as sent only once acked. */
export class ConfirmPublisher implements MessagePublisher {
  private channel: ConfirmChannel | undefined;

  constructor(
    connection: AmqpConnection,
    private readonly confirmTimeoutMs: number = DEFAULT_CONFIRM_TIMEOUT_MS,
  ) {
    connection.onConnect(async (model) => {
      const channel = await model.createConfirmChannel();
      channel.on('error', () => undefined);
      channel.on('close', () => {
        if (this.channel === channel) {
          this.channel = undefined;
          connection.recycle(model);
        }
      });
      this.channel = channel;
    });
  }

  publish(message: OutgoingMessage): Promise<void> {
    const destination = message.exchange === '' ? message.routingKey : message.exchange;
    return inMessageSpan(
      {
        name: `${destination} publish`,
        kind: 'producer',
        parent: publishParent(message.headers),
        attributes: {
          'messaging.operation.type': 'send',
          'messaging.destination.name': destination,
          'messaging.rabbitmq.destination.routing_key': message.routingKey,
          'messaging.message.id': message.messageId,
          'mall.message_type': message.type,
        },
      },
      (trace) => this.send({ ...message, headers: { ...message.headers, ...trace } }),
    );
  }

  private send(message: OutgoingMessage): Promise<void> {
    const channel = this.channel;
    if (channel === undefined) {
      return Promise.reject(new BrokerUnavailableError());
    }
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new PublishNotConfirmedError('no confirmation in time'));
      }, this.confirmTimeoutMs);
      try {
        channel.publish(
          message.exchange,
          message.routingKey,
          message.body,
          {
            persistent: true,
            contentType: 'application/json',
            messageId: message.messageId,
            type: message.type,
            ...(message.correlationId === undefined
              ? {}
              : { correlationId: message.correlationId }),
            headers: { ...message.headers },
            ...(message.expirationMs === undefined
              ? {}
              : { expiration: String(message.expirationMs) }),
          },
          (error: unknown) => {
            clearTimeout(timer);
            if (error === null || error === undefined) {
              resolve();
            } else {
              reject(new PublishNotConfirmedError('negatively acknowledged', { cause: error }));
            }
          },
        );
      } catch (error) {
        clearTimeout(timer);
        reject(new BrokerUnavailableError({ cause: error }));
      }
    });
  }
}
