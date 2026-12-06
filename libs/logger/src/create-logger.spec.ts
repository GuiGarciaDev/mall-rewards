import { setImmediate as nextTick } from 'node:timers/promises';
import { SpanRecorder } from '@mall/testing';
import { trace } from '@opentelemetry/api';
import { runWithCorrelationId } from './correlation-context';
import { createLogger } from './create-logger';
import { MemoryDestination } from './testing/memory-destination';

function setup() {
  const destination = new MemoryDestination();
  const logger = createLogger({ service: 'identity', level: 'debug', destination });
  return { destination, logger };
}

describe('createLogger', () => {
  it('NFR-G15: writes one JSON object per line with level, time, service and message', () => {
    const { destination, logger } = setup();

    logger.info({ userId: 'u-1' }, 'user registered');

    expect(destination.lines).toHaveLength(1);
    expect(destination.lines[0]).toMatch(/\n$/);
    expect(destination.records()[0]).toEqual({
      level: 'info',
      time: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/) as unknown,
      service: 'identity',
      userId: 'u-1',
      message: 'user registered',
    });
  });

  it('NFR-G15: adds the correlationId of the current async context to every line', async () => {
    const { destination, logger } = setup();

    await Promise.all([
      runWithCorrelationId('corr-a', async () => {
        await nextTick();
        logger.info('first');
      }),
      runWithCorrelationId('corr-b', async () => {
        logger.info('second');
        await nextTick();
        logger.warn('third');
      }),
    ]);
    logger.info('outside');

    const byMessage = Object.fromEntries(
      destination.records().map((record) => [record['message'], record['correlationId']]),
    );
    expect(byMessage).toEqual({
      first: 'corr-a',
      second: 'corr-b',
      third: 'corr-b',
      outside: undefined,
    });
  });

  it('NFR-G16: adds the trace and span ids of the active span, and nothing outside one', async () => {
    const spans = new SpanRecorder();
    try {
      const { destination, logger } = setup();

      const ids = trace.getTracer('test').startActiveSpan('work', (span) => {
        logger.info('inside');
        span.end();
        return span.spanContext();
      });
      logger.info('outside');

      const [inside, outside] = destination.records();
      expect(inside).toMatchObject({ traceId: ids.traceId, spanId: ids.spanId });
      expect(outside).not.toHaveProperty('traceId');
      expect(outside).not.toHaveProperty('spanId');
    } finally {
      await spans.stop();
    }
  });

  it('NFR-G13: redacts passwords and tokens at any depth, including inside arrays', () => {
    const { destination, logger } = setup();

    logger.info(
      {
        password: 'p4ssword-1',
        body: { refreshToken: 'refresh-secret', nested: [{ access_token: 'access-secret' }] },
        headers: { Authorization: 'Bearer header-secret', cookie: 'sid=cookie-secret' },
        passwordHash: '$argon2id$hash-secret',
      },
      'request',
    );

    const output = destination.text();
    const secrets = [
      'p4ssword-1',
      'refresh-secret',
      'access-secret',
      'header-secret',
      'cookie-secret',
      'hash-secret',
    ];
    expect(secrets.filter((secret) => output.includes(secret))).toEqual([]);
    expect(destination.records()[0]).toMatchObject({
      password: '[REDACTED]',
      body: { refreshToken: '[REDACTED]', nested: [{ access_token: '[REDACTED]' }] },
      headers: { Authorization: '[REDACTED]', cookie: '[REDACTED]' },
      passwordHash: '[REDACTED]',
    });
  });

  it('NFR-G13: masks CPFs in field values and in the message, with or without punctuation', () => {
    const { destination, logger } = setup();

    logger.info({ cpf: '52998224725', document: '529.982.247-25' }, 'registering 529.982.247-25');
    logger.info('second line with %s', '52998224725');

    expect(destination.text()).not.toMatch(/529\.?982\.?247/);
    expect(destination.records()).toMatchObject([
      {
        cpf: '***.***.***-25',
        document: '***.***.***-25',
        message: 'registering ***.***.***-25',
      },
      { message: 'second line with ***.***.***-25' },
    ]);
  });

  it('keeps numbers that are not CPF-sized and non-string values intact', () => {
    const { destination, logger } = setup();
    const createdAt = new Date('2026-12-01T10:00:00.000Z');

    logger.info({ ten: '1234567890', twelve: '123456789012', count: 52998224725, createdAt });

    expect(destination.records()[0]).toMatchObject({
      ten: '1234567890',
      twelve: '123456789012',
      count: 52998224725,
      createdAt: '2026-12-01T10:00:00.000Z',
    });
  });

  it('serializes errors with type, message and stack, masking their content', () => {
    const { destination, logger } = setup();
    const error = new TypeError('bad cpf 52998224725', { cause: 'root cause' });

    logger.error({ err: error }, 'failed');

    expect(destination.records()[0]?.['err']).toEqual({
      type: 'TypeError',
      message: 'bad cpf ***.***.***-25',
      stack: expect.stringContaining('TypeError: bad cpf ***.***.***-25') as unknown,
      cause: 'root cause',
    });
  });

  it('truncates deeply nested structures instead of walking them forever', () => {
    const { destination, logger } = setup();
    let nested: Record<string, unknown> = { leaf: true };
    for (let level = 0; level < 12; level += 1) {
      nested = { child: nested };
    }

    logger.info({ nested });

    expect(destination.text()).toContain('"[Truncated]"');
    expect(destination.text()).not.toContain('leaf');
  });

  it('logs at info level by default', () => {
    const destination = new MemoryDestination();
    const logger = createLogger({ service: 'identity', destination });

    logger.debug('hidden');
    logger.info('shown');

    expect(destination.records().map((record) => record['message'])).toEqual(['shown']);
  });
});
