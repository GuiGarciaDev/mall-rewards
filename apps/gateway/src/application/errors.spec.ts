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
      'MalformedPathError',
      () => new MalformedPathError(),
      'The request path contains dot segments or encoded separators.',
    ],
    ['RouteNotFoundError', () => new RouteNotFoundError(), 'No service handles this path.'],
    [
      'RateLimitExceededError',
      () => new RateLimitExceededError(5),
      'Too many requests. Try again later.',
    ],
    [
      'ServiceNotConfiguredError',
      () => new ServiceNotConfiguredError('wallet'),
      'The wallet service is not available.',
    ],
    [
      'CircuitOpenError',
      () => new CircuitOpenError('purchases', 3),
      'The purchases service is temporarily unavailable.',
    ],
    [
      'UpstreamTimeoutError',
      () => new UpstreamTimeoutError('identity'),
      'The identity service did not respond in time.',
    ],
    [
      'UpstreamUnreachableError',
      () => new UpstreamUnreachableError('rewards'),
      'The rewards service could not be reached.',
    ],
  ])(
    'NFR-G20: %s carries the detail shown to the client',
    (name: string, build: () => Error, message: string) => {
      const error = build();

      expect(error.name).toBe(name);
      expect(error.message).toBe(message);
    },
  );

  it('NFR-G20: keeps the cause of an unreachable upstream for the logs', () => {
    const cause = new Error('ECONNREFUSED');

    expect(new UpstreamUnreachableError('identity', { cause }).cause).toBe(cause);
  });
});
