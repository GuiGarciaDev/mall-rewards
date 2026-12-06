import { FixedClock } from '@mall/testing';
import {
  FakeTokenVerifier,
  InMemoryRateLimitCounter,
  InMemoryRevocationStore,
  RecordingLog,
} from '../../test/fakes';
import type { ServiceName } from '../domain/routes';
import { ComposeHome, HOME_PATH } from './compose-home';
import {
  ForbiddenError,
  RateLimitExceededError,
  UnauthenticatedError,
  UpstreamUnreachableError,
} from './errors';
import type { UpstreamClient, UpstreamRequest, UpstreamResponse } from './ports';
import { RequestGuard } from './request-guard';
import { UpstreamCalls } from './upstream-calls';

const ISSUED_AT = new Date('2026-12-06T11:55:00.000Z');
const customer = { id: 'customer-1', role: 'CUSTOMER', sessionId: 's-1', issuedAt: ISSUED_AT };
const admin = { id: 'admin-1', role: 'ADMIN', sessionId: 's-2', issuedAt: ISSUED_AT };

const BALANCE = { customerId: 'customer-1', balance: 120 };
const PURCHASES = [{ id: 'p-1' }, { id: 'p-2' }];
const REWARDS = [{ id: 'r-1', pointsCost: 50 }];

type Reply = UpstreamResponse | Error;

/** Answers each service on its own, so the order the sections are asked in does not matter. */
class ServiceUpstream implements UpstreamClient {
  readonly received: { request: UpstreamRequest; timeoutMs: number }[] = [];
  private readonly replies = new Map<ServiceName, Reply>();

  answer(service: ServiceName, reply: Reply): this {
    this.replies.set(service, reply);
    return this;
  }

  send(request: UpstreamRequest, timeoutMs: number): Promise<UpstreamResponse> {
    this.received.push({ request, timeoutMs });
    const reply = this.replies.get(request.service) ?? json(500, {});
    return reply instanceof Error ? Promise.reject(reply) : Promise.resolve(reply);
  }
}

function json(status: number, body: unknown): UpstreamResponse {
  return {
    status,
    headers: { 'content-type': 'application/json' },
    body: Buffer.from(JSON.stringify(body)),
  };
}

function healthy(upstream: ServiceUpstream): ServiceUpstream {
  return upstream
    .answer('wallet', json(200, BALANCE))
    .answer('purchases', json(200, { items: PURCHASES, total: 2, page: 1, pageSize: 5 }))
    .answer('rewards', json(200, { items: REWARDS, total: 1, page: 1, pageSize: 5 }));
}

const request = (headers: Record<string, string> = { authorization: 'Bearer customer-token' }) => ({
  method: 'GET',
  path: HOME_PATH,
  headers: {
    ...headers,
    'x-correlation-id': 'corr-home',
    'content-type': 'application/json',
    'content-length': '0',
  },
  clientIp: '10.0.0.1',
});

describe('ComposeHome', () => {
  let clock: FixedClock;
  let upstream: ServiceUpstream;
  let log: RecordingLog;
  let counter: InMemoryRateLimitCounter;

  function useCase(perClientLimit = 100): ComposeHome {
    const tokens = new FakeTokenVerifier();
    tokens.accept('customer-token', customer);
    tokens.accept('admin-token', admin);
    return new ComposeHome(
      new RequestGuard(
        tokens,
        new InMemoryRevocationStore(clock),
        counter,
        {
          perClient: { limit: perClientLimit, windowMs: 60_000 },
          login: { limit: 10, windowMs: 60_000 },
        },
        log,
      ),
      new UpstreamCalls(
        {
          upstreams: {
            wallet: 'http://wallet:3003',
            purchases: 'http://purchases:3002',
            rewards: 'http://rewards:3004',
          },
          circuitBreaker: { failureThreshold: 2, openDurationMs: 30_000 },
        },
        upstream,
        clock,
      ),
      { sectionTimeoutMs: 2_000 },
      log,
    );
  }

  beforeEach(() => {
    clock = new FixedClock(new Date('2026-12-06T12:00:00.000Z'));
    upstream = new ServiceUpstream();
    log = new RecordingLog();
    counter = new InMemoryRateLimitCounter(clock);
  });

  it('FR-GW05: returns the balance, the last 5 purchases and the featured rewards', async () => {
    healthy(upstream);

    await expect(useCase().execute(request())).resolves.toEqual({
      balance: { available: true, data: BALANCE },
      recentPurchases: { available: true, data: PURCHASES },
      featuredRewards: { available: true, data: REWARDS },
    });
  });

  it('FR-GW05: asks each service for its section with the customer token and correlation id', async () => {
    healthy(upstream);

    await useCase().execute(request());

    expect(
      upstream.received.map(({ request: sent, timeoutMs }) => ({
        service: sent.service,
        baseUrl: sent.baseUrl,
        method: sent.method,
        pathAndQuery: sent.pathAndQuery,
        headers: sent.headers,
        body: sent.body,
        timeoutMs,
      })),
    ).toEqual(
      expect.arrayContaining(
        [
          ['wallet', 'http://wallet:3003', '/wallet/me'],
          ['purchases', 'http://purchases:3002', '/purchases?page=1&pageSize=5'],
          ['rewards', 'http://rewards:3004', '/rewards/catalog?page=1&pageSize=5'],
        ].map(([service, baseUrl, pathAndQuery]) => ({
          service,
          baseUrl,
          method: 'GET',
          pathAndQuery,
          headers: {
            authorization: 'Bearer customer-token',
            'x-correlation-id': 'corr-home',
            accept: 'application/json',
          },
          body: undefined,
          timeoutMs: 2_000,
        })),
      ),
    );
    expect(upstream.received).toHaveLength(3);
  });

  it('FR-GW06: a service that cannot be reached flags only its own section', async () => {
    healthy(upstream).answer('wallet', new UpstreamUnreachableError('wallet'));

    const home = await useCase().execute(request());

    expect(home).toEqual({
      balance: { available: false },
      recentPurchases: { available: true, data: PURCHASES },
      featuredRewards: { available: true, data: REWARDS },
    });
    expect(log.warnings).toEqual([
      {
        context: expect.objectContaining({ section: 'balance', service: 'wallet' }) as unknown,
        message: 'home section unavailable',
      },
    ]);
  });

  it.each([500, 503, 404, 401])(
    'FR-GW06: a section answered with %i is unavailable',
    async (status) => {
      healthy(upstream).answer('purchases', json(status, { title: 'nope' }));

      const home = await useCase().execute(request());

      expect(home.recentPurchases).toEqual({ available: false });
      expect(home.balance).toEqual({ available: true, data: BALANCE });
      expect(log.warnings).toEqual([
        {
          context: { section: 'recentPurchases', service: 'purchases', status },
          message: 'home section unavailable',
        },
      ]);
    },
  );

  it.each([
    ['not JSON', { status: 200, headers: {}, body: Buffer.from('<html>') }],
    ['a list without items', json(200, { total: 0 })],
    ['items that are not a list', json(200, { items: 'none' })],
  ])('FR-GW06: a list section answered with %s is unavailable', async (_case, reply) => {
    healthy(upstream).answer('rewards', reply);

    expect((await useCase().execute(request())).featuredRewards).toEqual({ available: false });
    expect(log.warnings.map(({ message }) => message)).toEqual([
      expect.stringMatching(/^home section unavailable/),
    ]);
  });

  it('FR-GW06: a list section answered with a bare list instead of a page is unavailable', async () => {
    healthy(upstream)
      .answer('rewards', json(200, { items: [] }))
      .answer('purchases', json(200, []));

    const home = await useCase().execute(request());

    expect(home.featuredRewards).toEqual({ available: true, data: [] });
    expect(home.recentPurchases).toEqual({ available: false });
    expect(log.warnings).toEqual([
      {
        context: { section: 'recentPurchases', service: 'purchases' },
        message: 'home section unavailable: unexpected answer',
      },
    ]);
  });

  it.each([
    ['a list', json(200, [1, 2])],
    ['a number', json(200, 7)],
    ['null', json(200, null)],
  ])('FR-GW06: a balance answered with %s is unavailable', async (_case, reply) => {
    healthy(upstream).answer('wallet', reply);

    expect((await useCase().execute(request())).balance).toEqual({ available: false });
  });

  it('FR-GW06: every section can be unavailable at once and the home still answers', async () => {
    await expect(useCase().execute(request())).resolves.toEqual({
      balance: { available: false },
      recentPurchases: { available: false },
      featuredRewards: { available: false },
    });
  });

  it('FR-GW06: once the wallet breaker is open the section is flagged without calling it', async () => {
    healthy(upstream).answer('wallet', json(503, {}));
    const home = useCase();
    await home.execute(request());
    await home.execute(request());
    upstream.received.length = 0;

    const third = await home.execute(request());

    expect(third.balance).toEqual({ available: false });
    expect(upstream.received.map(({ request: sent }) => sent.service).sort()).toEqual([
      'purchases',
      'rewards',
    ]);
  });

  it('FR-GW05: refuses a request without a valid access token before calling any service', async () => {
    healthy(upstream);

    await expect(useCase().execute(request({}))).rejects.toThrow(UnauthenticatedError);
    await expect(useCase().execute(request({ authorization: 'Bearer forged' }))).rejects.toThrow(
      UnauthenticatedError,
    );
    expect(upstream.received).toEqual([]);
  });

  it('FR-GW05: only customers have a home', async () => {
    healthy(upstream);

    await expect(
      useCase().execute(request({ authorization: 'Bearer admin-token' })),
    ).rejects.toThrow(new ForbiddenError('Only customers have a home.'));
    expect(upstream.received).toEqual([]);
  });

  it('NFR-GW01: the home counts as one request of the customer, not one per section', async () => {
    healthy(upstream);
    const home = useCase(2);

    await home.execute(request());
    await home.execute(request());

    await expect(home.execute(request())).rejects.toThrow(RateLimitExceededError);
    expect(upstream.received).toHaveLength(6);
  });
});
