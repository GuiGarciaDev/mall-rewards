import type { NestExpressApplication } from '@nestjs/platform-express';
import { startRedis } from '@mall/testing';
import type { StartedRedisContainer } from '@testcontainers/redis';
import type { ServerResponse } from 'node:http';
import {
  connectGatewayRedis,
  createTokenFactory,
  startGateway,
  type ReceivedRequest,
  TestUpstream,
  testConfig,
  type TokenFactory,
} from './support';

const BALANCE = { customerId: 'customer-1', balance: 340, updatedAt: '2026-12-06T12:00:00.000Z' };
const PURCHASES = { items: [{ id: 'p-1' }, { id: 'p-2' }], total: 2, page: 1, pageSize: 5 };
const REWARDS = { items: [{ id: 'r-1', pointsCost: 100 }], total: 1, page: 1, pageSize: 5 };

function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}

function serviceDocument(path: string, schema: string) {
  return {
    openapi: '3.0.0',
    info: { title: path, version: '1.0.0' },
    paths: {
      [path]: {
        get: {
          operationId: 'Controller_get',
          responses: {
            '200': {
              content: {
                'application/json': { schema: { $ref: `#/components/schemas/${schema}` } },
              },
            },
          },
        },
      },
    },
    components: { schemas: { [schema]: { type: 'object' } } },
  };
}

/** Answers its section and its documentation, as the real service does. */
function serve(path: string, body: unknown, docsPath: string) {
  return (request: ReceivedRequest, response: ServerResponse) => {
    if (request.url === '/docs/json') {
      json(response, 200, serviceDocument(docsPath, 'PageResponse'));
    } else if (request.url === path) {
      json(response, 200, body);
    } else {
      json(response, 404, { title: 'Not Found' });
    }
  };
}

/** The value of one series, whatever the order of its labels. */
function sample(text: string, name: string, labels: Record<string, string>): number | undefined {
  const wanted = Object.entries(labels)
    .map(([label, value]) => `${label}="${value}"`)
    .sort()
    .join(',');
  for (const line of text.split('\n')) {
    const match = /^([a-z_]+)\{(.*)\} (\S+)$/.exec(line);
    if (match?.[1] === name && match[2]?.split(',').sort().join(',') === wanted) {
      return Number(match[3]);
    }
  }
  return undefined;
}

describe('gateway BFF, documentation and metrics against real upstreams', () => {
  let container: StartedRedisContainer;
  let tokens: TokenFactory;
  let identity: TestUpstream;
  let wallet: TestUpstream;
  let purchases: TestUpstream;
  let rewards: TestUpstream;
  const apps: NestExpressApplication[] = [];

  async function gateway(env: Record<string, string> = {}): Promise<string> {
    const started = await startGateway(
      testConfig({
        GATEWAY_REDIS_URL: container.getConnectionUrl(),
        IDENTITY_URL: identity.url,
        WALLET_URL: wallet.url,
        PURCHASES_URL: purchases.url,
        REWARDS_URL: rewards.url,
        GATEWAY_HOME_SECTION_TIMEOUT_MS: '300',
        ...env,
      }),
      { redis: await connectGatewayRedis(container.getConnectionUrl()) },
    );
    apps.push(started.app);
    return started.url;
  }

  const home = async (url: string, token: string | undefined) =>
    fetch(`${url}/api/me/home`, {
      headers: {
        'x-correlation-id': 'corr-home-1',
        ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      },
    });

  beforeAll(async () => {
    container = await startRedis();
    tokens = await createTokenFactory();
    [identity, wallet, purchases, rewards] = await Promise.all([
      TestUpstream.start(),
      TestUpstream.start(),
      TestUpstream.start(),
      TestUpstream.start(),
    ]);
    identity.jwks = tokens.jwks;
  });

  beforeEach(() => {
    for (const upstream of [identity, wallet, purchases, rewards]) {
      upstream.reset();
    }
    identity.respondWith(serve('/auth/me', {}, '/auth/login'));
    wallet.respondWith(serve('/wallet/me', BALANCE, '/wallet/me'));
    purchases.respondWith(serve('/purchases?page=1&pageSize=5', PURCHASES, '/purchases'));
    rewards.respondWith(serve('/rewards/catalog?page=1&pageSize=5', REWARDS, '/rewards/catalog'));
  });

  afterEach(async () => {
    await Promise.all(apps.splice(0).map((app) => app.close()));
  });

  afterAll(async () => {
    await Promise.all([identity, wallet, purchases, rewards].map((upstream) => upstream.stop()));
    await container.stop();
  });

  describe('GET /api/me/home', () => {
    it('FR-GW05: answers the balance, the last 5 purchases and the featured rewards in one response', async () => {
      const url = await gateway();
      const token = await tokens.sign('customer-1');

      const response = await home(url, token);

      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      expect(response.headers.get('x-correlation-id')).toBe('corr-home-1');
      expect(await response.json()).toEqual({
        balance: { available: true, data: BALANCE },
        recentPurchases: { available: true, data: PURCHASES.items },
        featuredRewards: { available: true, data: REWARDS.items },
      });
      for (const upstream of [wallet, purchases, rewards]) {
        expect(upstream.received).toHaveLength(1);
        expect(upstream.received[0]?.headers).toMatchObject({
          authorization: `Bearer ${token}`,
          'x-correlation-id': 'corr-home-1',
          accept: 'application/json',
        });
      }
    });

    it('FR-GW06: with the wallet unreachable, answers 200 with only the balance flagged unavailable', async () => {
      const url = await gateway({ WALLET_URL: 'http://127.0.0.1:1' });

      const response = await home(url, await tokens.sign('customer-1'));

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        balance: { available: false },
        recentPurchases: { available: true, data: PURCHASES.items },
        featuredRewards: { available: true, data: REWARDS.items },
      });
    });

    it('FR-GW06: a section slower than its timeout is flagged without holding the page', async () => {
      rewards.respondWith((_request, response) => {
        setTimeout(() => {
          json(response, 200, REWARDS);
        }, 2_000);
      });
      const url = await gateway();

      const started = performance.now();
      const response = await home(url, await tokens.sign('customer-1'));
      const elapsedMs = performance.now() - started;

      expect(await response.json()).toMatchObject({
        balance: { available: true },
        featuredRewards: { available: false },
      });
      expect(elapsedMs).toBeLessThan(1_500);
    });

    it('FR-GW05: answers 401 without a token and 403 to an admin, calling no service', async () => {
      const url = await gateway();

      const anonymous = await home(url, undefined);
      const admin = await home(url, await tokens.sign('admin-1', { role: 'ADMIN' }));

      expect(anonymous.status).toBe(401);
      expect(admin.status).toBe(403);
      expect(admin.headers.get('content-type')).toMatch(/^application\/problem\+json/);
      expect([wallet, purchases, rewards].map((upstream) => upstream.received.length)).toEqual([
        0, 0, 0,
      ]);
    });
  });

  describe('GET /docs', () => {
    it('FR-GW07: serves one document with every service under the gateway paths', async () => {
      const url = await gateway();

      const response = await fetch(`${url}/docs/json`);
      const document = (await response.json()) as {
        paths: Record<string, unknown>;
        components: { schemas: Record<string, unknown> };
      };

      expect(response.status).toBe(200);
      expect(Object.keys(document.paths).sort()).toEqual([
        '/api/auth/login',
        '/api/me/home',
        '/api/purchases',
        '/api/rewards/catalog',
        '/api/wallet/me',
      ]);
      expect(Object.keys(document.components.schemas).sort()).toEqual([
        'identity.PageResponse',
        'purchases.PageResponse',
        'rewards.PageResponse',
        'wallet.PageResponse',
      ]);
      expect(document).not.toHaveProperty('x-unavailable-services');
    });

    it('FR-GW07: lists a service whose documentation cannot be read and still serves the others', async () => {
      rewards.respondWith((_request, response) => {
        json(response, 500, {});
      });
      const url = await gateway();

      const document = (await (await fetch(`${url}/docs/json`)).json()) as Record<string, unknown>;

      expect(document['x-unavailable-services']).toEqual(['rewards']);
      expect(Object.keys(document['paths'] as object)).not.toContain('/api/rewards/catalog');
      expect(Object.keys(document['paths'] as object)).toContain('/api/wallet/me');
    });

    it('FR-GW07: serves the Swagger UI at /docs', async () => {
      const url = await gateway();

      const page = await fetch(`${url}/docs`);

      expect(page.status).toBe(200);
      expect(page.headers.get('content-type')).toMatch(/^text\/html/);
      expect(await page.text()).toMatch(/swagger-ui/);
    });
  });

  describe('GET /metrics', () => {
    it('NFR-G17 NFR-GW05: exposes the requests, the calls to each service, the overhead and the breakers', async () => {
      const url = await gateway();
      const token = await tokens.sign('customer-1');
      await home(url, token);
      await fetch(`${url}/api/wallet/me`, { headers: { authorization: `Bearer ${token}` } });

      const response = await fetch(`${url}/metrics`);
      const text = await response.text();

      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toMatch(/^text\/plain; version=0\.0\.4/);
      expect(
        sample(text, 'http_server_request_duration_seconds_count', {
          service: 'gateway',
          method: 'GET',
          route: '/api/me/home',
          status_code: '200',
        }),
      ).toBe(1);
      expect(
        sample(text, 'gateway_upstream_request_duration_seconds_count', {
          service: 'gateway',
          upstream: 'wallet',
          outcome: '200',
        }),
      ).toBe(2);
      expect(sample(text, 'gateway_proxy_overhead_seconds_count', { service: 'gateway' })).toBe(1);
      expect(
        sample(text, 'gateway_circuit_state', {
          service: 'gateway',
          upstream: 'wallet',
          state: 'closed',
        }),
      ).toBe(1);
      expect(
        sample(text, 'gateway_circuit_state', {
          service: 'gateway',
          upstream: 'wallet',
          state: 'open',
        }),
      ).toBe(0);
    });
  });
});
