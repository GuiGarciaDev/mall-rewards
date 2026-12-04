import type { ChannelModel } from 'amqplib';

export interface ExchangeSpec {
  name: string;
  type: 'topic' | 'direct' | 'fanout';
}

export interface BindingSpec {
  exchange: string;
  routingKey: string;
}

export interface QueueSpec {
  name: string;
  bindings?: readonly BindingSpec[];
  /** Declares `<name>.dlq`, where messages go once their consumer gives up on them. */
  deadLetterQueue?: boolean;
  /**
   * Declares `<name>.delay`, for delays the application schedules: a queue without consumers where
   * each message waits for its own expiration and then returns to `<name>`. The time is per
   * message, so changing it never conflicts with the arguments of a queue that already exists.
   */
  delayQueue?: boolean;
  /**
   * Declares `<name>.retry`, the same kind of queue for the consumer's own delayed retries. It is
   * apart from the delay queue because RabbitMQ only expires the message at the head of a queue:
   * a short retry behind a long scheduled delay would wait for the long one.
   */
  retryQueue?: boolean;
}

export interface Topology {
  exchanges?: readonly ExchangeSpec[];
  queues?: readonly QueueSpec[];
}

export const DEFAULT_EXCHANGE = '';

export function deadLetterQueueOf(queue: string): string {
  return `${queue}.dlq`;
}

export function delayQueueOf(queue: string): string {
  return `${queue}.delay`;
}

export function retryQueueOf(queue: string): string {
  return `${queue}.retry`;
}

/** Declares the topology in code; every declaration is idempotent, so each instance runs it. */
export async function declareTopology(model: ChannelModel, topology: Topology): Promise<void> {
  const channel = await model.createChannel();
  try {
    for (const exchange of topology.exchanges ?? []) {
      await channel.assertExchange(exchange.name, exchange.type, { durable: true });
    }
    for (const queue of topology.queues ?? []) {
      await channel.assertQueue(queue.name, { durable: true });
      for (const binding of queue.bindings ?? []) {
        await channel.bindQueue(queue.name, binding.exchange, binding.routingKey);
      }
      if (queue.deadLetterQueue === true) {
        await channel.assertQueue(deadLetterQueueOf(queue.name), { durable: true });
      }
      const waitingQueues = [
        ...(queue.delayQueue === true ? [delayQueueOf(queue.name)] : []),
        ...(queue.retryQueue === true ? [retryQueueOf(queue.name)] : []),
      ];
      for (const waiting of waitingQueues) {
        await channel.assertQueue(waiting, {
          durable: true,
          deadLetterExchange: DEFAULT_EXCHANGE,
          deadLetterRoutingKey: queue.name,
        });
      }
    }
  } finally {
    await channel.close();
  }
}
