import { FixedClock } from '@mall/testing';
import {
  FakeTokenVerifier,
  FakeUpstream,
  InMemoryRateLimitCounter,
  ok,
  RecordingLog,
  status,
  UnavailableRateLimitCounter,
} from '../../test/fakes';
import {
  CircuitOpenError,
  MalformedPathError,
  RateLimitExceededError,
  RouteNotFoundError,
  ServiceNotConfiguredError,
  UnauthenticatedError,
  UpstreamTimeoutError,
  UpstreamUnreachableError,
} from './errors';
import { ForwardRequest, type ForwardingSettings } from './forward-request';
import type { GatewayRequest, RateLimitCounter } from './ports';

const settings: ForwardingSettings = {
  upstreams: { identity: 'http://identity:3001', purchases: 'http://purchases:3002' },
  upstreamTimeoutMs: 5_000,
  rateLimits: {
    perClient: { limit: 5, windowMs: 60_000 },
    login: { limit: 2, windowMs: 60_000 },
  },
  circuitBreaker: { failureThreshold: 3, openDurationMs: 30_000 },
};

const customer = { id: 'user-1', role: 'CUSTOMER' };

function gatewayRequest(overrides: Partial<GatewayRequest> = {}): GatewayRequest {
  return {
    method: 'GET',
    path: '/api/auth/me',
    query: '',
    headers: { authorization: 'Bearer valid-token' },
    body: undefined,
    clientIp: '10.0.0.1',
    ...overrides,
  };
}

const login = (clientIp = '10.0.0.1') =>
  gatewayRequest({ method: 'POST', path: '/api/auth/login', headers: {}, clientIp });

describe('ForwardRequest', () => {
  let clock: FixedClock;
  let tokens: FakeTokenVerifier;
  let upstream: FakeUpstream;
  let log: RecordingLog;
  let counter: RateLimitCounter;

  function useCase(overrides: Partial<ForwardingSettings> = {}): ForwardRequest {
    return new ForwardRequest({ ...settings, ...overrides }, tokens, counter, upstream, clock, log);
  }

  beforeEach(() => {
    clock = new FixedClock(new Date('2026-12-01T12:00:00.000Z'));
    tokens = new FakeTokenVerifier();
    tokens.accept('valid-token', customer);
    upstream = new FakeUpstream();
    log = new RecordingLog();
    counter = new InMemoryRateLimitCounter(clock);
  });

  describe('routing', () => {
    it('FR-GW01: forwards to the service of the prefix, without /api, keeping the query string', async () => {
      const response = await useCase().execute(
        gatewayRequest({
          method: 'POST',
          path: '/api/purchases/receipts',
          query: '?page=2&size=10',
          headers: { authorization: 'Bearer valid-token', 'content-type': 'application/json' },
          body: Buffer.from('{"a":1}'),
        }),
      );

      expect(response).toEqual(ok());
      expect(upstream.received).toEqual([
        {
          request: {
            service: 'purchases',
            baseUrl: 'http://purchases:3002',
            method: 'POST',
            pathAndQuery: '/purchases/receipts?page=2&size=10',
            headers: { authorization: 'Bearer valid-token', 'content-type': 'application/json' },
            body: Buffer.from('{"a":1}'),
          },
          timeoutMs: 5_000,
        },
      ]);
    });

    it('FR-GW01: returns the upstream response as it came, client errors included', async () => {
      upstream.reply(status(409));

      await expect(useCase().execute(gatewayRequest())).resolves.toEqual(status(409));
    });

    it('FR-GW01: rejects a path no service handles, without calling any upstream', async () => {
      await expect(useCase().execute(gatewayRequest({ path: '/api/unknown' }))).rejects.toThrow(
        RouteNotFoundError,
      );
      expect(upstream.received).toEqual([]);
    });

    it('FR-GW01: rejects dot segments before routing', async () => {
      await expect(
        useCase().execute(gatewayRequest({ path: '/api/auth/login/%2e%2e/me' })),
      ).rejects.toThrow(MalformedPathError);
      expect(upstream.received).toEqual([]);
    });

    it('FR-GW01: answers 503 for a service whose address is not configured', async () => {
      const error = await useCase()
        .execute(gatewayRequest({ path: '/api/wallet/balance' }))
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ServiceNotConfiguredError);
      expect(error).toMatchObject({ service: 'wallet' });
      expect(upstream.received).toEqual([]);
    });
  });

  describe('authentication', () => {
    it.each([
      ['no Authorization header', {}],
      ['a scheme other than Bearer', { authorization: 'Basic dXNlcjpwYXNz' }],
      ['an empty bearer token', { authorization: 'Bearer ' }],
      ['a repeated Authorization header', { authorization: ['Bearer valid-token'] }],
      ['text before the scheme', { authorization: 'XBearer valid-token' }],
      ['text after the token', { authorization: 'Bearer valid-token extra' }],
    ])('FR-GW03: rejects a protected route with %s', async (_case, headers) => {
      await expect(useCase().execute(gatewayRequest({ headers }))).rejects.toThrow(
        new UnauthenticatedError('A bearer access token is required.'),
      );
      expect(upstream.received).toEqual([]);
    });

    it('FR-GW03: rejects a protected route with a token the verifier refuses', async () => {
      await expect(
        useCase().execute(gatewayRequest({ headers: { authorization: 'Bearer forged' } })),
      ).rejects.toThrow(new UnauthenticatedError('The access token is invalid or expired.'));
      expect(upstream.received).toEqual([]);
    });

    it('FR-GW02: forwards a public route without a token', async () => {
      await useCase().execute(
        gatewayRequest({ method: 'POST', path: '/api/auth/register', headers: {} }),
      );

      expect(upstream.received.map(({ request }) => request.pathAndQuery)).toEqual([
        '/auth/register',
      ]);
    });

    it('FR-GW02: forwards a public route even with an invalid token, leaving it to the service', async () => {
      await useCase().execute(
        gatewayRequest({ method: 'GET', path: '/.well-known/jwks.json', headers: {} }),
      );
      await useCase().execute(
        gatewayRequest({
          method: 'POST',
          path: '/api/auth/refresh',
          headers: { authorization: 'Bearer forged' },
        }),
      );

      expect(upstream.received.map(({ request }) => request.pathAndQuery)).toEqual([
        '/.well-known/jwks.json',
        '/auth/refresh',
      ]);
    });
  });

  describe('rate limiting', () => {
    it('NFR-GW01: allows the limit of requests per user and rejects the next one', async () => {
      const forward = useCase();
      for (let i = 0; i < 5; i += 1) {
        await forward.execute(gatewayRequest());
      }

      const error = await forward.execute(gatewayRequest()).catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(RateLimitExceededError);
      expect(error).toMatchObject({ retryAfterSeconds: 60 });
      expect(upstream.received).toHaveLength(5);
    });

    it('NFR-GW01: counts a user across IPs and keeps other users apart', async () => {
      tokens.accept('other-token', { id: 'user-2', role: 'CUSTOMER' });
      const forward = useCase();
      for (let i = 0; i < 5; i += 1) {
        await forward.execute(gatewayRequest({ clientIp: `10.0.0.${String(i)}` }));
      }

      await expect(forward.execute(gatewayRequest({ clientIp: '10.9.9.9' }))).rejects.toThrow(
        RateLimitExceededError,
      );
      await expect(
        forward.execute(gatewayRequest({ headers: { authorization: 'Bearer other-token' } })),
      ).resolves.toEqual(ok());
    });

    it('NFR-GW01: limits login attempts per IP below the general limit', async () => {
      const forward = useCase();
      await forward.execute(login());
      await forward.execute(login());

      await expect(forward.execute(login())).rejects.toThrow(RateLimitExceededError);
      await expect(forward.execute(login('10.0.0.2'))).resolves.toEqual(ok());
      await expect(
        forward.execute(
          gatewayRequest({ method: 'POST', path: '/api/auth/register', headers: {} }),
        ),
      ).resolves.toEqual(ok());
    });

    it('NFR-GW01: lets requests through again when the window ends', async () => {
      const forward = useCase();
      await forward.execute(login());
      await forward.execute(login());
      await expect(forward.execute(login())).rejects.toThrow(RateLimitExceededError);

      clock.advanceBy(60_000);

      await expect(forward.execute(login())).resolves.toEqual(ok());
    });

    it('NFR-GW01: does not count requests rejected for a missing token', async () => {
      const forward = useCase();
      for (let i = 0; i < 10; i += 1) {
        await forward.execute(gatewayRequest({ headers: {} })).catch(() => undefined);
      }

      await expect(forward.execute(gatewayRequest())).resolves.toEqual(ok());
    });

    it('NFR-GW01: allows the request and warns when the counter is unavailable', async () => {
      counter = new UnavailableRateLimitCounter();

      await expect(useCase().execute(login())).resolves.toEqual(ok());
      expect(upstream.received).toHaveLength(1);
      expect(log.warnings).toEqual([
        {
          context: { err: new Error('redis is down') },
          message: 'rate limit unavailable, request allowed',
        },
      ]);
    });
  });

  describe('resilience', () => {
    async function fail(forward: ForwardRequest, times: number): Promise<void> {
      for (let i = 0; i < times; i += 1) {
        await forward.execute(gatewayRequest()).catch(() => undefined);
      }
    }

    it('NFR-GW02: passes the configured timeout to the upstream call and propagates a timeout', async () => {
      upstream.reply(new UpstreamTimeoutError('identity'));

      await expect(useCase({ upstreamTimeoutMs: 1_234 }).execute(gatewayRequest())).rejects.toThrow(
        UpstreamTimeoutError,
      );
      expect(upstream.received[0]?.timeoutMs).toBe(1_234);
    });

    it('NFR-GW02: opens the circuit after consecutive 5xx responses and stops calling the upstream', async () => {
      upstream.reply(status(500), status(502), status(503));
      const forward = useCase();
      await forward.execute(gatewayRequest());
      await forward.execute(gatewayRequest());
      await forward.execute(gatewayRequest());

      const error = await forward.execute(gatewayRequest()).catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(CircuitOpenError);
      expect(error).toMatchObject({ service: 'identity', retryAfterSeconds: 30 });
      expect(upstream.received).toHaveLength(3);
    });

    it('NFR-GW02: counts timeouts and unreachable upstreams as failures', async () => {
      upstream.reply(
        new UpstreamTimeoutError('identity'),
        new UpstreamUnreachableError('identity'),
        new Error('socket hang up'),
      );
      const forward = useCase();
      await fail(forward, 3);

      await expect(forward.execute(gatewayRequest())).rejects.toThrow(CircuitOpenError);
      expect(upstream.received).toHaveLength(3);
    });

    it('NFR-GW02: does not count 4xx responses as failures', async () => {
      upstream.reply(status(500), status(500), status(404), status(500), status(500));
      const forward = useCase({
        rateLimits: { ...settings.rateLimits, perClient: { limit: 100, windowMs: 60_000 } },
      });
      await fail(forward, 5);

      await expect(forward.execute(gatewayRequest())).resolves.toEqual(ok());
    });

    it('NFR-GW02: keeps one circuit per service', async () => {
      upstream.reply(status(500), status(500), status(500));
      const forward = useCase();
      await fail(forward, 3);

      await expect(
        forward.execute(gatewayRequest({ path: '/api/purchases/receipts' })),
      ).resolves.toEqual(ok());
    });

    it('NFR-GW02: rounds the remaining open time up to whole seconds', async () => {
      upstream.reply(status(500), status(500), status(500));
      const forward = useCase();
      await fail(forward, 3);
      clock.advanceBy(28_500);

      await expect(forward.execute(gatewayRequest())).rejects.toMatchObject({
        retryAfterSeconds: 2,
      });
    });

    it('NFR-GW02: sends one probe after the open period and closes the circuit when it succeeds', async () => {
      upstream.reply(status(500), status(500), status(500));
      const forward = useCase();
      await fail(forward, 3);
      clock.advanceBy(30_000);

      await expect(forward.execute(gatewayRequest())).resolves.toEqual(ok());
      await expect(forward.execute(gatewayRequest())).resolves.toEqual(ok());
      expect(upstream.received).toHaveLength(5);
    });

    it('NFR-GW02: rejects other requests with Retry-After 1 while the probe is in flight', async () => {
      upstream.reply(status(500), status(500), status(500));
      const forward = useCase();
      await fail(forward, 3);
      clock.advanceBy(30_000);

      const probe = forward.execute(gatewayRequest());
      const concurrent = await forward.execute(gatewayRequest()).catch((caught: unknown) => caught);
      await probe;

      expect(concurrent).toBeInstanceOf(CircuitOpenError);
      expect(concurrent).toMatchObject({ retryAfterSeconds: 1 });
    });
  });
});
