import { outgoing, ValidatePurchase } from '@mall/contracts';
import { FixedClock, SequentialIdGenerator, SpanRecorder } from '@mall/testing';
import { context, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import { EventOutboxWriter } from './outbox';
import { PostgresOutbox } from './postgres-outbox';
import { contextOf, inMessageSpan, publishParent, traceHeaders } from './trace-context';

const TRACEPARENT = /^00-([0-9a-f]{32})-([0-9a-f]{16})-01$/;
const FOREIGN = {
  traceparent: '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01',
};

describe('trace context of messages', () => {
  let spans: SpanRecorder;

  beforeEach(() => {
    spans = new SpanRecorder();
  });

  afterEach(async () => {
    await spans.stop();
  });

  const inSpan = <T>(work: () => T): T =>
    trace.getTracer('test').startActiveSpan('outer', (span) => {
      try {
        return work();
      } finally {
        span.end();
      }
    });

  it('NFR-G16: carries no headers outside a trace', () => {
    expect(traceHeaders()).toEqual({});
  });

  it('NFR-G16: carries the active span as a W3C traceparent header', () => {
    const { headers, ids } = inSpan(() => ({
      headers: traceHeaders(),
      ids: trace.getActiveSpan()?.spanContext(),
    }));

    expect(headers['traceparent']).toBe(`00-${String(ids?.traceId)}-${String(ids?.spanId)}-01`);
  });

  it('NFR-G16: outbox entries written inside a span carry its trace context', () => {
    const clock = new FixedClock(new Date('2026-12-06T10:00:00.000Z'));
    const writer = new EventOutboxWriter(
      new PostgresOutbox(clock),
      new SequentialIdGenerator(),
      clock,
    );
    const event = outgoing(ValidatePurchase, {
      purchaseId: '3f1c8a52-6a0e-4d55-9d0b-2b1f7c2a9e11',
    });

    const [inside] = inSpan(() => writer.entriesFor([event]));
    const [outside] = writer.entriesFor([event]);

    expect(inside?.headers?.['traceparent']).toMatch(TRACEPARENT);
    expect(outside).not.toHaveProperty('headers');
  });

  it('NFR-G16: reads the parent from the headers of a message', () => {
    const parent = trace.getSpanContext(contextOf(FOREIGN));

    expect(parent).toMatchObject({
      traceId: '0af7651916cd43dd8448eb211c80319c',
      spanId: 'b7ad6b7169203331',
      isRemote: true,
    });
  });

  it('NFR-G16: a message published inside a span belongs to that span, not to its old headers', () => {
    const { parent, active } = inSpan(() => ({
      parent: trace.getSpanContext(publishParent(FOREIGN)),
      active: trace.getActiveSpan()?.spanContext(),
    }));

    expect(parent?.spanId).toBe(active?.spanId);
  });

  it('NFR-G16: a message published outside any span continues the trace of its headers', () => {
    expect(trace.getSpanContext(publishParent(FOREIGN))?.traceId).toBe(
      '0af7651916cd43dd8448eb211c80319c',
    );
  });

  it('NFR-G16: runs the work in a span of the given kind under the parent, handing it its context', async () => {
    const headers = await inMessageSpan(
      {
        name: 'queue process',
        kind: 'consumer',
        parent: contextOf(FOREIGN),
        attributes: { 'messaging.destination.name': 'queue' },
      },
      (own) => Promise.resolve(own),
    );

    const [span] = spans.named('queue process');
    expect(span?.kind).toBe(SpanKind.CONSUMER);
    expect(span?.parentSpanContext?.spanId).toBe('b7ad6b7169203331');
    expect(span?.attributes).toEqual({
      'messaging.system': 'rabbitmq',
      'messaging.destination.name': 'queue',
    });
    expect(headers['traceparent']).toBe(
      `00-0af7651916cd43dd8448eb211c80319c-${String(span?.spanContext().spanId)}-01`,
    );
  });

  it('NFR-G16: a producer span is of the producer kind', async () => {
    await inMessageSpan(
      { name: 'x publish', kind: 'producer', parent: context.active(), attributes: {} },
      () => Promise.resolve(),
    );

    expect(spans.named('x publish')[0]?.kind).toBe(SpanKind.PRODUCER);
  });

  it('NFR-G16: a failure marks the span as an error, records it and is rethrown', async () => {
    await expect(
      inMessageSpan(
        { name: 'failing', kind: 'consumer', parent: context.active(), attributes: {} },
        () => Promise.reject(new Error('handler broke')),
      ),
    ).rejects.toThrow('handler broke');

    const [span] = spans.named('failing');
    expect(span?.status.code).toBe(SpanStatusCode.ERROR);
    expect(span?.events.map((event) => event.attributes?.['exception.message'])).toEqual([
      'handler broke',
    ]);
    expect(span?.endTime).toBeDefined();
  });
});
