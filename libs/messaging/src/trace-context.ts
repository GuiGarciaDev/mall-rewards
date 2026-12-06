import {
  type Attributes,
  context,
  type Context,
  propagation,
  type Span,
  SpanKind,
  SpanStatusCode,
  trace,
} from '@opentelemetry/api';

/**
 * NFR-G16. Messages carry the W3C trace context in their headers (`traceparent`, `tracestate`).
 * An event written to the outbox keeps the context of the request or message that produced it, so
 * the relay, which publishes it later from a loop of its own, still continues that trace.
 */
type Carrier = Record<string, string>;

const getter = {
  keys: (carrier: Readonly<Record<string, unknown>>) => Object.keys(carrier),
  get: (carrier: Readonly<Record<string, unknown>>, key: string) => {
    const value = carrier[key];
    return typeof value === 'string' ? value : undefined;
  },
};

/** The trace context of the active span as message headers; empty outside a trace. */
export function traceHeaders(from: Context = context.active()): Carrier {
  const carrier: Carrier = {};
  propagation.inject(from, carrier);
  return carrier;
}

/** The context written in the headers, or the active one when they carry none. */
export function contextOf(headers: Readonly<Record<string, unknown>> | undefined): Context {
  return propagation.extract(context.active(), headers ?? {}, getter);
}

/**
 * Where a published message belongs: the span being handled (a request, or a message forwarded to
 * its retry queue or DLQ), else the trace its headers carry (the relay, which runs outside any).
 */
export function publishParent(headers: Readonly<Record<string, unknown>> | undefined): Context {
  return trace.getSpan(context.active()) === undefined ? contextOf(headers) : context.active();
}

export interface MessageSpan {
  name: string;
  kind: 'producer' | 'consumer';
  parent: Context;
  attributes: Attributes;
}

/**
 * Runs `work` in a span under `parent`. `work` receives the span's own context as headers, for a
 * producer to write in the message it publishes.
 */
export function inMessageSpan<T>(
  span: MessageSpan,
  work: (headers: Carrier, active: Span) => Promise<T>,
): Promise<T> {
  return trace.getTracer('@mall/messaging').startActiveSpan(
    span.name,
    {
      kind: span.kind === 'producer' ? SpanKind.PRODUCER : SpanKind.CONSUMER,
      attributes: { 'messaging.system': 'rabbitmq', ...span.attributes },
    },
    span.parent,
    async (active) => {
      try {
        return await work(traceHeaders(), active);
      } catch (error) {
        active.recordException(error instanceof Error ? error : new Error(String(error)));
        active.setStatus({ code: SpanStatusCode.ERROR });
        throw error;
      } finally {
        active.end();
      }
    },
  );
}
