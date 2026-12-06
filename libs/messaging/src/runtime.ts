import type { AmqpConnection } from './connection';
import type { AmqpConsumer } from './amqp-consumer';
import type { SqlClient, TransactionRunner } from './outbox';

/** A loop the runtime starts after connecting and stops before closing, such as an outbox relay. */
export interface BackgroundWorker {
  start(): void;
  stop(): Promise<void>;
}

/**
 * Starts and stops a service's messaging in order: on shutdown the consumers finish what they are
 * handling, then the relay its batch, and only then the connection closes (NFR-G19).
 */
export class MessagingRuntime {
  constructor(
    readonly connection: AmqpConnection,
    private readonly relays: readonly BackgroundWorker[] = [],
    private readonly consumers: readonly AmqpConsumer[] = [],
  ) {}

  async start(): Promise<void> {
    await this.connection.start();
    for (const relay of this.relays) {
      relay.start();
    }
  }

  async stop(): Promise<void> {
    await Promise.all(this.consumers.map((consumer) => consumer.stop()));
    await Promise.all(this.relays.map((relay) => relay.stop()));
    await this.connection.close();
  }
}

/** What a Prisma client offers for interactive transactions, as the outbox needs it. */
export interface TransactionalClient {
  $transaction<T>(
    work: (client: SqlClient) => Promise<T>,
    options?: { timeout?: number; maxWait?: number },
  ): Promise<T>;
}

// Longer than the publisher's confirmation timeout: the relay holds its transaction while waiting.
const RELAY_TRANSACTION_TIMEOUT_MS = 15_000;

export function transactionRunnerOf(client: TransactionalClient): TransactionRunner {
  return (work) => client.$transaction(work, { timeout: RELAY_TRANSACTION_TIMEOUT_MS });
}
