import { createLogger } from './create-logger';
import { NestPinoLogger } from './nest-logger';
import { MemoryDestination } from './testing/memory-destination';

function setup() {
  const destination = new MemoryDestination();
  const logger = new NestPinoLogger(
    createLogger({ service: 'identity', level: 'trace', destination }),
  );
  return { destination, logger };
}

describe('NestPinoLogger', () => {
  it('maps every Nest level to the matching Pino level with the context', () => {
    const { destination, logger } = setup();

    logger.log('log', 'Ctx');
    logger.warn('warn', 'Ctx');
    logger.debug('debug', 'Ctx');
    logger.verbose('verbose', 'Ctx');
    logger.fatal('fatal', 'Ctx');

    expect(
      destination.records().map(({ level, message, context }) => ({ level, message, context })),
    ).toEqual([
      { level: 'info', message: 'log', context: 'Ctx' },
      { level: 'warn', message: 'warn', context: 'Ctx' },
      { level: 'debug', message: 'debug', context: 'Ctx' },
      { level: 'trace', message: 'verbose', context: 'Ctx' },
      { level: 'fatal', message: 'fatal', context: 'Ctx' },
    ]);
  });

  it('records the stack Nest passes before the context on errors', () => {
    const { destination, logger } = setup();

    logger.error('boom', 'Error: boom\n    at here', 'ExceptionsHandler');

    expect(destination.records()[0]).toEqual(
      expect.objectContaining({
        level: 'error',
        message: 'boom',
        context: 'ExceptionsHandler',
        stack: 'Error: boom\n    at here',
      }),
    );
  });

  it('logs without context fields when none is given', () => {
    const { destination, logger } = setup();

    logger.log(42);

    const record = destination.records()[0];
    expect(record?.['message']).toBe('42');
    expect(record).not.toHaveProperty('context');
    expect(record).not.toHaveProperty('stack');
  });

  it('does not treat a lone context as a stack', () => {
    const { destination, logger } = setup();

    logger.error('failure', 'OnlyContext');

    const record = destination.records()[0];
    expect(record?.['context']).toBe('OnlyContext');
    expect(record).not.toHaveProperty('stack');
  });

  it('serializes Error instances and merges plain objects', () => {
    const { destination, logger } = setup();

    logger.error(new RangeError('out of range'), 'Ctx');
    logger.log({ event: 'started', port: 3000 }, 'Bootstrap');

    expect(destination.records()).toEqual([
      expect.objectContaining({
        level: 'error',
        message: 'out of range',
        context: 'Ctx',
        err: expect.objectContaining({ type: 'RangeError', message: 'out of range' }) as unknown,
      }),
      expect.objectContaining({ event: 'started', port: 3000, context: 'Bootstrap' }),
    ]);
  });
});
