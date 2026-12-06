import { createEnvelope, type Envelope, ValidatePurchase } from '@mall/contracts';
import { currentCorrelationId } from '@mall/logger';
import { backoffDelay } from './backoff';
import {
  type ConsumerSettings,
  DEAD_LETTER_REASON_HEADER,
  DELAY_COUNT_HEADER,
  type MessageHandler,
  MessageProcessor,
  type ProcessedMessages,
  UnprocessableMessageError,
} from './consumer';
import type { MessagePublisher, OutgoingMessage } from './publisher';

class RecordingPublisher implements MessagePublisher {
  readonly published: OutgoingMessage[] = [];
  failing = false;

  publish(message: OutgoingMessage): Promise<void> {
    if (this.failing) {
      return Promise.reject(new Error('broker down'));
    }
    this.published.push(message);
    return Promise.resolve();
  }
}

const silentLogger = { info: () => undefined, warn: () => undefined, error: () => undefined };

const envelope = createEnvelope(
  ValidatePurchase,
  { purchaseId: '3f1c8a52-6a0e-4d55-9d0b-2b1f7c2a9e11' },
  {
    eventId: 'a7c1e2d3-4b5f-4c6d-8e7f-901234567890',
    occurredAt: new Date('2026-12-03T12:00:00.000Z'),
    correlationId: 'corr-42',
  },
);

function messageOf(body: unknown, headers: Record<string, unknown> = {}) {
  return {
    content: Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)),
    headers,
    messageId: 'a7c1e2d3-4b5f-4c6d-8e7f-901234567890',
    type: 'ValidatePurchase',
    correlationId: 'corr-42',
  };
}

const settings: ConsumerSettings = {
  queue: 'purchases.validation',
  accepts: [ValidatePurchase],
  attempts: 3,
  backoff: { baseMs: 100, maxMs: 1_000 },
  afterRetries: { kind: 'dead-letter' },
};

function setup(
  handler: MessageHandler,
  overrides: Partial<ConsumerSettings> = {},
  processed: ProcessedMessages | null = null,
) {
  const publisher = new RecordingPublisher();
  const waits: number[] = [];
  const processor = new MessageProcessor(
    { ...settings, ...overrides },
    handler,
    publisher,
    silentLogger,
    processed,
    (ms) => {
      waits.push(ms);
      return Promise.resolve();
    },
    () => 1,
  );
  return { processor, publisher, waits };
}

function failingTimes(failures: number) {
  const calls: Envelope[] = [];
  const handler: MessageHandler = (received) => {
    calls.push(received);
    return calls.length <= failures
      ? Promise.reject(new Error(`failure ${String(calls.length)}`))
      : Promise.resolve();
  };
  return { handler, calls };
}

describe('MessageProcessor', () => {
  it('acks a valid message the handler processes, publishing nothing', async () => {
    const { handler, calls } = failingTimes(0);
    const { processor, publisher } = setup(handler);

    const disposition = await processor.process(messageOf(envelope));

    expect(disposition).toBe('ack');
    expect(calls).toEqual([envelope]);
    expect(publisher.published).toEqual([]);
  });

  it('NFR-G08: retries at once with exponential backoff and succeeds on the third attempt', async () => {
    const { handler, calls } = failingTimes(2);
    const { processor, publisher, waits } = setup(handler);

    const disposition = await processor.process(messageOf(envelope));

    expect(disposition).toBe('ack');
    expect(calls).toHaveLength(3);
    expect(waits).toEqual([100, 200]);
    expect(publisher.published).toEqual([]);
  });

  it('NFR-G08: after 3 failed attempts sends the message to the DLQ with the reason', async () => {
    const { handler, calls } = failingTimes(10);
    const { processor, publisher, waits } = setup(handler);
    const message = messageOf(envelope, {
      'x-custom': 'kept',
      'x-death': 'dropped',
      'x-first-death-queue': 'purchases.validation.retry',
      'x-last-death-reason': 'expired',
    });

    const disposition = await processor.process(message);

    expect(disposition).toBe('ack');
    expect(calls).toHaveLength(3);
    expect(waits).toEqual([100, 200]);
    expect(publisher.published[0]).not.toHaveProperty('expirationMs');
    expect(publisher.published).toEqual([
      {
        exchange: '',
        routingKey: 'purchases.validation.dlq',
        body: message.content,
        messageId: message.messageId,
        type: 'ValidatePurchase',
        correlationId: 'corr-42',
        headers: {
          'x-custom': 'kept',
          [DEAD_LETTER_REASON_HEADER]: 'retries exhausted: failure 3',
        },
      },
    ]);
  });

  it('NFR-G08: keeps the first 500 characters of a long failure as the reason', async () => {
    const handler: MessageHandler = () => Promise.reject(new Error('x'.repeat(600)));
    const { processor, publisher } = setup(handler);

    await processor.process(messageOf(envelope));

    const reason = String(publisher.published[0]?.headers?.[DEAD_LETTER_REASON_HEADER]);
    expect(reason).toBe(`retries exhausted: ${'x'.repeat(481)}`);
    expect(reason).toHaveLength(500);
  });

  it('NFR-G08: forwards a message without id or type with empty ones', async () => {
    const { handler } = failingTimes(10);
    const { processor, publisher } = setup(handler);

    await processor.process({ content: Buffer.from(JSON.stringify(envelope)), headers: {} });

    expect(publisher.published).toMatchObject([{ messageId: '', type: '' }]);
  });

  it('NFR-G03: names the headers the broker tools read, and the error of an unprocessable message', () => {
    expect([DEAD_LETTER_REASON_HEADER, DELAY_COUNT_HEADER]).toEqual([
      'x-dead-letter-reason',
      'x-delay-count',
    ]);
    expect(new UnprocessableMessageError('bad').name).toBe('UnprocessableMessageError');
  });

  it('NFR-G08: with the delay policy parks the message in the retry queue and counts the delay', async () => {
    const { handler } = failingTimes(10);
    const { processor, publisher } = setup(handler, {
      afterRetries: { kind: 'delay', delayMs: 1_500, maxDelays: 3 },
    });

    const first = await processor.process(messageOf(envelope));
    const third = await processor.process(messageOf(envelope, { [DELAY_COUNT_HEADER]: 2 }));

    expect([first, third]).toEqual(['ack', 'ack']);
    expect(
      publisher.published.map(({ routingKey, expirationMs, headers }) => ({
        routingKey,
        expirationMs,
        headers,
      })),
    ).toEqual([
      {
        routingKey: 'purchases.validation.retry',
        expirationMs: 1_500,
        headers: { [DELAY_COUNT_HEADER]: 1 },
      },
      {
        routingKey: 'purchases.validation.retry',
        expirationMs: 1_500,
        headers: { [DELAY_COUNT_HEADER]: 3 },
      },
    ]);
  });

  it.each([3, 4, 'garbage'])(
    'NFR-G08: with the delay policy sends to the DLQ once the delays are used up (count %s of 3)',
    async (count) => {
      const { handler } = failingTimes(10);
      const { processor, publisher } = setup(handler, {
        afterRetries: { kind: 'delay', delayMs: 1_500, maxDelays: 3 },
      });

      await processor.process(messageOf(envelope, { [DELAY_COUNT_HEADER]: count }));

      expect(publisher.published.map((message) => message.routingKey)).toEqual([
        'purchases.validation.dlq',
      ]);
    },
  );

  it.each([
    ['not JSON', '{oops', 'INVALID_MESSAGE: not JSON'],
    ['an unknown type', { ...envelope, eventType: 'Nope' }, 'UNKNOWN_MESSAGE_TYPE: Nope'],
    ['no type at all', 42, 'UNKNOWN_MESSAGE_TYPE: null'],
    ['a null body', 'null', 'UNKNOWN_MESSAGE_TYPE: null'],
    [
      'a payload outside the schema',
      { ...envelope, payload: { purchaseId: 'x' } },
      'INVALID_MESSAGE: payload.purchaseId Invalid UUID',
    ],
    [
      'another version',
      { ...envelope, eventVersion: 2 },
      'INVALID_MESSAGE: eventVersion Invalid input: expected 1',
    ],
  ])(
    'NFR-G03: sends a message with %s to the DLQ without calling the handler',
    async (_case, body, reason) => {
      const { handler, calls } = failingTimes(0);
      const { processor, publisher } = setup(handler);

      const disposition = await processor.process(messageOf(body));

      expect(disposition).toBe('ack');
      expect(calls).toEqual([]);
      expect(publisher.published.map((message) => message.headers)).toEqual([
        { [DEAD_LETTER_REASON_HEADER]: reason },
      ]);
    },
  );

  it('NFR-G07: acks a message already processed without running the handler again', async () => {
    const { handler, calls } = failingTimes(0);
    const seen: string[] = [];
    const { processor } = setup(
      handler,
      {},
      {
        isProcessed: (consumer, messageId) => {
          seen.push(`${consumer}:${messageId}`);
          return Promise.resolve(true);
        },
      },
    );

    const disposition = await processor.process(messageOf(envelope));

    expect(disposition).toBe('ack');
    expect(calls).toEqual([]);
    expect(seen).toEqual([`purchases.validation:${envelope.eventId}`]);
  });

  it('NFR-G07: runs the handler of a message not processed yet', async () => {
    const { handler, calls } = failingTimes(0);
    const { processor } = setup(handler, {}, { isProcessed: () => Promise.resolve(false) });

    await processor.process(messageOf(envelope));

    expect(calls).toHaveLength(1);
  });

  it('sends an unprocessable message to the DLQ after a single attempt', async () => {
    const calls: Envelope[] = [];
    const { processor, publisher } = setup((received) => {
      calls.push(received);
      return Promise.reject(new UnprocessableMessageError('PURCHASE_NOT_FOUND'));
    });

    await processor.process(messageOf(envelope));

    expect(calls).toHaveLength(1);
    expect(publisher.published.map((message) => message.headers)).toEqual([
      { [DEAD_LETTER_REASON_HEADER]: 'PURCHASE_NOT_FOUND' },
    ]);
  });

  it('requeues the message when its copy to the DLQ is not confirmed', async () => {
    const { handler } = failingTimes(10);
    const { processor, publisher } = setup(handler);
    publisher.failing = true;

    expect(await processor.process(messageOf('{oops'))).toBe('requeue');
    expect(await processor.process(messageOf(envelope))).toBe('requeue');
  });

  it('NFR-G15: runs the handler with the correlation id of the message', async () => {
    let seen: string | undefined;
    const { processor } = setup(() => {
      seen = currentCorrelationId();
      return Promise.resolve();
    });

    await processor.process(messageOf(envelope));

    expect(seen).toBe('corr-42');
  });
});

describe('backoffDelay', () => {
  const backoff = { baseMs: 100, maxMs: 350 };

  it.each([
    [1, 0, 50],
    [1, 1, 100],
    [2, 0, 100],
    [2, 1, 200],
    [3, 0.5, 262.5],
    [4, 1, 350],
  ])('NFR-G08: attempt %s with random %s waits %s ms', (attempt, random, expected) => {
    expect(backoffDelay(attempt, backoff, () => random)).toBe(expected);
  });
});
