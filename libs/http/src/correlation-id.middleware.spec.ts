import { createLogger } from '@mall/logger';
import { SequentialIdGenerator, SpanRecorder } from '@mall/testing';
import { trace } from '@opentelemetry/api';
import type { NextFunction, Request, Response } from 'express';
import { EventEmitter } from 'node:events';
import { CORRELATION_ID_ATTRIBUTE, correlationIdMiddleware } from './correlation-id.middleware';

function requestWith(correlationId: string | undefined): Request {
  return {
    method: 'GET',
    path: '/things',
    header: (name: string) => (name === 'x-correlation-id' ? correlationId : undefined),
  } as unknown as Request;
}

function response(): Response {
  const emitter = new EventEmitter();
  return Object.assign(emitter, {
    statusCode: 200,
    setHeader: () => undefined,
  }) as unknown as Response;
}

describe('correlationIdMiddleware', () => {
  let spans: SpanRecorder;

  beforeEach(() => {
    spans = new SpanRecorder();
  });

  afterEach(async () => {
    await spans.stop();
  });

  it.each([
    ['the one the client sent', 'client-id-1', 'client-id-1'],
    ['a new one when the client sent none', undefined, '00000000-0000-4000-8000-000000000001'],
  ])('NFR-G16: marks the request span with %s', (_case, received, expected) => {
    const middleware = correlationIdMiddleware(
      new SequentialIdGenerator(),
      createLogger({ service: 'test', level: 'silent' }),
    );
    const next: NextFunction = () => undefined;

    trace.getTracer('test').startActiveSpan('GET /things', (span) => {
      middleware(requestWith(received), response(), next);
      span.end();
    });

    expect(spans.named('GET /things')[0]?.attributes).toEqual({
      [CORRELATION_ID_ATTRIBUTE]: expected,
    });
  });
});
