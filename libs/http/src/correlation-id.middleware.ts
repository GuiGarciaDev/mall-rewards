import type { IdGenerator } from '@mall/kernel';
import { type Logger, runWithCorrelationId } from '@mall/logger';
import { trace } from '@opentelemetry/api';
import type { NextFunction, Request, Response } from 'express';

export const CORRELATION_ID_HEADER = 'x-correlation-id';
export const CORRELATION_ID_ATTRIBUTE = 'mall.correlation_id';

const ACCEPTED_CORRELATION_ID = /^[A-Za-z0-9._-]{1,128}$/;

export function correlationIdMiddleware(idGenerator: IdGenerator, logger: Logger) {
  return (request: Request, response: Response, next: NextFunction): void => {
    const received = request.header(CORRELATION_ID_HEADER);
    const correlationId =
      received !== undefined && ACCEPTED_CORRELATION_ID.test(received)
        ? received
        : idGenerator.generate();

    response.setHeader(CORRELATION_ID_HEADER, correlationId);
    // Searchable in Jaeger: a request's trace is found from the id the client got back.
    trace.getActiveSpan()?.setAttribute(CORRELATION_ID_ATTRIBUTE, correlationId);

    runWithCorrelationId(correlationId, () => {
      const startedAt = performance.now();
      response.once('finish', () => {
        // The query string is left out: it may carry tokens.
        const fields: Record<string, unknown> = {
          method: request.method,
          path: request.path,
          status: response.statusCode,
          durationMs: Math.round(performance.now() - startedAt),
        };
        if (logger.isLevelEnabled('debug')) {
          fields['body'] = request.body as unknown;
        }
        logger.info(fields, 'request completed');
      });
      next();
    });
  };
}
