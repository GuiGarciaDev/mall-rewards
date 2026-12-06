import { setTimeout as sleep } from 'node:timers/promises';
import type { Envelope, MessageContract } from '@mall/contracts';
import { runWithCorrelationId } from '@mall/logger';
import { type BackoffSettings, backoffDelay } from './backoff';
import type { MessagingLogger } from './logger';
import type { MessagePublisher } from './publisher';
import { DEFAULT_EXCHANGE, deadLetterQueueOf, retryQueueOf } from './topology';

/**
 * What a consumer does once the immediate retries are exhausted (NFR-G08): send the message to its
 * DLQ, or park it in its retry queue and try again later, up to `maxDelays` times before the DLQ.
 */
export type AfterRetriesPolicy =
  { kind: 'dead-letter' } | { kind: 'delay'; delayMs: number; maxDelays: number };

export interface ConsumerSettings {
  /** The queue consumed; its DLQ and retry queue are named after it. Also the inbox consumer name. */
  queue: string;
  accepts: readonly MessageContract[];
  /** Handler runs per delivery, the first one included. */
  attempts: number;
  backoff: BackoffSettings;
  afterRetries: AfterRetriesPolicy;
}

export type MessageHandler = (envelope: Envelope) => Promise<void>;

/** Whether the consumer already handled a message, read before running the handler again. */
export interface ProcessedMessages {
  isProcessed(consumer: string, messageId: string): Promise<boolean>;
}

/** Thrown by a handler for a message that no retry can fix: it goes to the DLQ at once. */
export class UnprocessableMessageError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'UnprocessableMessageError';
  }
}

export interface ReceivedMessage {
  content: Buffer;
  headers: Readonly<Record<string, unknown>>;
  messageId?: string | undefined;
  type?: string | undefined;
  correlationId?: string | undefined;
}

export type Disposition = 'ack' | 'requeue';

export const DEAD_LETTER_REASON_HEADER = 'x-dead-letter-reason';
export const DELAY_COUNT_HEADER = 'x-delay-count';

type Parsed = { envelope: Envelope } | { invalid: string };

/**
 * Decides what happens to one delivery: validated against its contract (NFR-G03), skipped when
 * already processed (NFR-G07), retried at once with backoff and jitter, then the policy (NFR-G08).
 * A message outside the contract goes to the DLQ without stopping the consumer.
 */
export class MessageProcessor {
  constructor(
    private readonly settings: ConsumerSettings,
    private readonly handler: MessageHandler,
    private readonly publisher: MessagePublisher,
    private readonly logger: MessagingLogger,
    private readonly processed: ProcessedMessages | null = null,
    private readonly wait: (ms: number) => Promise<unknown> = sleep,
    private readonly random: () => number = Math.random,
  ) {}

  async process(message: ReceivedMessage): Promise<Disposition> {
    const parsed = this.parse(message.content);
    if ('invalid' in parsed) {
      this.logger.warn({ queue: this.settings.queue, reason: parsed.invalid }, 'invalid message');
      return this.deadLetter(message, parsed.invalid);
    }
    const { envelope } = parsed;
    return runWithCorrelationId(envelope.correlationId, () => this.handle(message, envelope));
  }

  private async handle(message: ReceivedMessage, envelope: Envelope): Promise<Disposition> {
    const context = {
      queue: this.settings.queue,
      eventId: envelope.eventId,
      eventType: envelope.eventType,
    };
    let lastError: unknown;
    for (let attempt = 1; attempt <= this.settings.attempts; attempt += 1) {
      try {
        if (await this.processed?.isProcessed(this.settings.queue, envelope.eventId)) {
          return 'ack';
        }
        await this.handler(envelope);
        return 'ack';
      } catch (error) {
        if (error instanceof UnprocessableMessageError) {
          this.logger.warn({ ...context, reason: error.message }, 'unprocessable message');
          return this.deadLetter(message, error.message);
        }
        lastError = error;
        this.logger.warn({ ...context, attempt, err: error }, 'message handler failed');
        if (attempt < this.settings.attempts) {
          await this.wait(backoffDelay(attempt, this.settings.backoff, this.random));
        }
      }
    }
    return this.afterRetries(message, lastError);
  }

  private async afterRetries(message: ReceivedMessage, error: unknown): Promise<Disposition> {
    const policy = this.settings.afterRetries;
    const reason = `retries exhausted: ${error instanceof Error ? error.message : String(error)}`;
    if (policy.kind === 'dead-letter') {
      return this.deadLetter(message, reason);
    }
    const delays = Number(message.headers[DELAY_COUNT_HEADER] ?? 0);
    if (!Number.isInteger(delays) || delays >= policy.maxDelays) {
      return this.deadLetter(message, reason);
    }
    return this.forward(message, retryQueueOf(this.settings.queue), {
      headers: { [DELAY_COUNT_HEADER]: delays + 1 },
      expirationMs: policy.delayMs,
    });
  }

  private deadLetter(message: ReceivedMessage, reason: string): Promise<Disposition> {
    return this.forward(message, deadLetterQueueOf(this.settings.queue), {
      headers: { [DEAD_LETTER_REASON_HEADER]: reason.slice(0, 500) },
    });
  }

  /** Acked only once the copy is confirmed: otherwise the broker delivers the original again. */
  private async forward(
    message: ReceivedMessage,
    queue: string,
    extra: { headers: Record<string, string | number>; expirationMs?: number },
  ): Promise<Disposition> {
    try {
      await this.publisher.publish({
        exchange: DEFAULT_EXCHANGE,
        routingKey: queue,
        body: message.content,
        messageId: message.messageId ?? '',
        type: message.type ?? '',
        ...(message.correlationId === undefined ? {} : { correlationId: message.correlationId }),
        headers: { ...stringHeaders(message.headers), ...extra.headers },
        ...(extra.expirationMs === undefined ? {} : { expirationMs: extra.expirationMs }),
      });
      return 'ack';
    } catch (error) {
      this.logger.error({ queue, err: error }, 'could not forward the message, requeued');
      return 'requeue';
    }
  }

  private parse(content: Buffer): Parsed {
    let json: unknown;
    try {
      json = JSON.parse(content.toString('utf8'));
    } catch {
      return { invalid: 'INVALID_MESSAGE: not JSON' };
    }
    const type =
      typeof json === 'object' && json !== null
        ? (json as { eventType?: unknown }).eventType
        : null;
    const contract = this.settings.accepts.find((candidate) => candidate.type === type);
    if (contract === undefined) {
      return { invalid: `UNKNOWN_MESSAGE_TYPE: ${String(type)}` };
    }
    const result = contract.envelope.safeParse(json);
    if (!result.success) {
      const issue = result.error.issues[0];
      return {
        invalid: `INVALID_MESSAGE: ${issue?.path.join('.') ?? ''} ${issue?.message ?? ''}`.trim(),
      };
    }
    return { envelope: result.data };
  }
}

const BROKER_DEATH_HEADER = /^x-(first-|last-)?death/;

function stringHeaders(
  headers: Readonly<Record<string, unknown>>,
): Record<string, string | number> {
  const result: Record<string, string | number> = {};
  for (const [name, value] of Object.entries(headers)) {
    // The broker's own bookkeeping (x-death, x-first-death-*, x-last-death-*) is not carried over.
    if (
      !BROKER_DEATH_HEADER.test(name) &&
      (typeof value === 'string' || typeof value === 'number')
    ) {
      result[name] = value;
    }
  }
  return result;
}
