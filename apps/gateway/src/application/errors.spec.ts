import {
  CircuitOpenError,
  MalformedPathError,
  RateLimitExceededError,
  RouteNotFoundError,
  ServiceNotConfiguredError,
  UpstreamTimeoutError,
  UpstreamUnreachableError,
} from './errors';

describe('gateway errors', () => {
  it.each([
    [
      new MalformedPathError(),
      'MalformedPathError',
      'The request path contains dot segments or encoded separators.',
    ],
    [new RouteNotFoundError(), 'RouteNotFoundError', 'No service handles this path.'],
    [
      new RateLimitExceededError(5),
      'RateLimitExceededError',
      'Too many requests. Try again later.',
    ],
    [
      new ServiceNotConfiguredError('wallet'),
      'ServiceNotConfiguredError',
      'The wallet service is not available.',
    ],
    [
      new CircuitOpenError('purchases', 3),
      'CircuitOpenError',
      'The purchases service is temporarily unavailable.',
    ],
    [
      new UpstreamTimeoutError('identity'),
      'UpstreamTimeoutError',
      'The identity service did not respond in time.',
    ],
    [
      new UpstreamUnreachableError('rewards'),
      'UpstreamUnreachableError',
      'The rewards service could not be reached.',
    ],
  ])(
    'NFR-G20: %s carries the detail shown to the client',
    (error: Error, name: string, message: string) => {
      expect(error.name).toBe(name);
      expect(error.message).toBe(message);
    },
  );

  it('NFR-G20: keeps the cause of an unreachable upstream for the logs', () => {
    const cause = new Error('ECONNREFUSED');

    expect(new UpstreamUnreachableError('identity', { cause }).cause).toBe(cause);
  });
});
