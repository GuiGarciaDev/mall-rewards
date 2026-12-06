import { isSpanContextValid, trace } from '@opentelemetry/api';
import pino, { type DestinationStream, type Level, type Logger } from 'pino';
import { currentCorrelationId } from './correlation-context';
import { maskCpf, sanitize } from './sanitize';

export interface LoggerOptions {
  service: string;
  level?: Level | 'silent';
  destination?: DestinationStream;
}

export function createLogger({ service, level = 'info', destination }: LoggerOptions): Logger {
  return pino(
    {
      level,
      base: { service },
      messageKey: 'message',
      timestamp: pino.stdTimeFunctions.isoTime,
      // Errors are already turned into plain objects by sanitize; Pino's default serializer would
      // rewrite them as type "Object".
      serializers: { err: (error: unknown) => error },
      formatters: {
        level: (label) => ({ level: label }),
        log: (object) => sanitize(object) as Record<string, unknown>,
      },
      mixin: () => {
        const correlationId = currentCorrelationId();
        const span = trace.getActiveSpan()?.spanContext();
        return {
          ...(correlationId === undefined ? {} : { correlationId }),
          // Lets a log line be found from its trace in Jaeger, and the other way round.
          ...(span !== undefined && isSpanContextValid(span)
            ? { traceId: span.traceId, spanId: span.spanId }
            : {}),
        };
      },
      hooks: {
        logMethod(args, method) {
          const sanitized = args.map((argument) =>
            typeof argument === 'string' ? maskCpf(argument) : argument,
          );
          method.apply(this, sanitized as Parameters<typeof method>);
        },
      },
    },
    destination,
  );
}
