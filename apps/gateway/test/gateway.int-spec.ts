import type { NestExpressApplication } from '@nestjs/platform-express';
import { eventually, FixedClock, startRedis } from '@mall/testing';
import type { StartedRedisContainer } from '@testcontainers/redis';
import type { Redis } from 'ioredis';
import { spawnSync } from 'node:child_process';
import { request as httpRequest } from 'node:http';
import { MAX_BODY_BYTES } from '../src/infra/create-app';
import { RATE_LIMIT_REDIS_OPTIONS } from '../src/infra/redis/redis-rate-limit.counter';
import {
  closedPort,
  connectGatewayRedis,
  connectRedis,
  createTokenFactory,
  startGateway,
  TestUpstream,
  testConfig,
  type TokenFactory,
} from './support';

function docker(
  command: string,
  container: string,
  options: { allowFailure?: boolean } = {},
): void {
  const result = spawnSync('docker', [command, container], { encoding: 'utf8' });
  if (result.status !== 0 && options.allowFailure !== true) {
    throw new Error(`docker ${command} failed: ${result.stderr}`);
  }
}

const ALLOWED_ORIGIN = 'https://app.mall.test';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('gateway against real upstreams and Redis', () => {
  let container: StartedRedisContainer;
  let redisUrl: string;
  let redis: Redis;
  let identity: TestUpstream;
  let purchases: TestUpstream;
  let tokens: TokenFactory;
  let gateway: { app: NestExpressApplication; url: string };
  const extraApps: NestExpressApplication[] = [];

  function env(overrides: Record<string, string> = {}): Record<string, string> {
    return {
      GATEWAY_REDIS_URL: redisUrl,
      IDENTITY_URL: identity.url,
      PURCHASES_URL: purchases.url,
      GATEWAY_UPSTREAM_TIMEOUT_MS: '500',
      GATEWAY_CIRCUIT_FAILURE_THRESHOLD: '3',
      GATEWAY_CORS_ORIGINS: ALLOWED_ORIGIN,
      ...overrides,
    };
  }

  async function extraGateway(
    overrides: Record<string, string> = {},
    infrastructure: Parameters<typeof startGateway>[1] = {},
  ): Promise<string> {
    const started = await startGateway(testConfig(env(overrides)), {
      ...infrastructure,
      redis: infrastructure.redis ?? (await connectGatewayRedis(redisUrl)),
    });
    extraApps.push(started.app);
    return started.url;
  }

  const login = (url: string, headers: Record<string, string> = {}) =>
    fetch(`${url}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: '{"email":"ana@example.com","password":"wrong"}',
    });

  beforeAll(async () => {
    container = await startRedis();
    redisUrl = container.getConnectionUrl();
    redis = await connectRedis(redisUrl);
    tokens = await createTokenFactory();
    identity = await TestUpstream.start();
    identity.jwks = tokens.jwks;
    purchases = await TestUpstream.start();
    gateway = await startGateway(testConfig(env()), { redis: await connectGatewayRedis(redisUrl) });
  });

  beforeEach(async () => {
    await redis.flushall();
    identity.reset();
    purchases.reset();
  });

  afterEach(async () => {
    await Promise.all(extraApps.splice(0).map((app) => app.close()));
  });

  afterAll(async () => {
    await gateway.app.close();
    await identity.stop();
    await purchases.stop();
    redis.disconnect();
    await container.stop();
  });

  describe('routing and authentication', () => {
    it('FR-GW01: forwards each prefix to its service, without /api and with the query string', async () => {
      const token = await tokens.sign('user-1');
      const auth = { authorization: `Bearer ${token}` };

      const me = await fetch(`${gateway.url}/api/auth/me?fields=name`, { headers: auth });
      const receipts = await fetch(`${gateway.url}/api/purchases/receipts/7`, { headers: auth });

      expect(me.status).toBe(200);
      expect(await me.json()).toEqual({ ok: true });
      expect(receipts.status).toBe(200);
      expect(identity.received.map((r) => `${r.method} ${r.url}`)).toEqual([
        'GET /auth/me?fields=name',
      ]);
      expect(purchases.received.map((r) => `${r.method} ${r.url}`)).toEqual([
        'GET /purchases/receipts/7',
      ]);
    });

    it('FR-GW01: relays the upstream status, headers and body unchanged', async () => {
      identity.respondWith((_request, response) => {
        response
          .writeHead(409, { 'content-type': 'application/problem+json', 'x-custom': 'kept' })
          .end('{"title":"Conflict","status":409}');
      });

      const response = await fetch(`${gateway.url}/api/auth/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{"email":"ana@example.com"}',
      });

      expect(response.status).toBe(409);
      expect(response.headers.get('content-type')).toBe('application/problem+json');
      expect(response.headers.get('x-custom')).toBe('kept');
      expect(await response.json()).toEqual({ title: 'Conflict', status: 409 });
      expect(identity.received[0]?.body.toString()).toBe('{"email":"ana@example.com"}');
      expect(identity.received[0]?.headers['content-type']).toBe('application/json');
    });

    it('FR-GW01: answers 404, 400 and 503 as problem details without calling any upstream', async () => {
      const token = await tokens.sign('user-1');
      const auth = { authorization: `Bearer ${token}` };

      const unknown = await fetch(`${gateway.url}/api/unknown`, { headers: auth });
      const traversal = await fetch(`${gateway.url}/api/auth/login/..%2fme`, { headers: auth });
      const wallet = await fetch(`${gateway.url}/api/wallet/balance`, { headers: auth });

      expect(unknown.status).toBe(404);
      expect(unknown.headers.get('content-type')).toMatch(/^application\/problem\+json/);
      expect(traversal.status).toBe(400);
      expect(wallet.status).toBe(503);
      expect(await wallet.json()).toMatchObject({
        status: 503,
        detail: 'The wallet service is not available.',
      });
      expect(identity.received).toEqual([]);
      expect(purchases.received).toEqual([]);
    });

    it('FR-GW02: forwards the public routes without a token', async () => {
      for (const route of ['register', 'login', 'refresh', 'logout']) {
        const response = await fetch(`${gateway.url}/api/auth/${route}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{}',
        });
        expect(response.status).toBe(200);
      }
      const jwks = await fetch(`${gateway.url}/.well-known/jwks.json`);

      expect(await jwks.json()).toEqual(tokens.jwks);
      expect(identity.received.map((r) => r.url)).toEqual([
        '/auth/register',
        '/auth/login',
        '/auth/refresh',
        '/auth/logout',
      ]);
    });

    it('NFR-ID06: after a rotation, accepts tokens of the pre-published next key without a restart or a new JWKS fetch', async () => {
      const next = await createTokenFactory('next-key');
      const keyServer = await TestUpstream.start();
      keyServer.jwks = { keys: [...tokens.jwks.keys, ...next.jwks.keys] };
      const url = await extraGateway({
        GATEWAY_JWKS_URL: `${keyServer.url}/.well-known/jwks.json`,
      });
      const call = async (token: string) =>
        (
          await fetch(`${url}/api/purchases/receipts`, {
            headers: { authorization: `Bearer ${token}` },
          })
        ).status;

      try {
        const beforeRotation = await call(await tokens.sign('user-1'));
        keyServer.jwks = { keys: next.jwks.keys };
        const afterRotation = await call(await next.sign('user-1'));

        expect([beforeRotation, afterRotation]).toEqual([200, 200]);
        expect(keyServer.jwksFetches).toBe(1);
      } finally {
        await keyServer.stop();
      }
    });

    it('FR-GW03: rejects protected routes with a missing, foreign, expired or wrong-audience token', async () => {
      const foreign = await (await createTokenFactory('test-key')).sign('user-1');
      const expired = await tokens.sign('user-1', {
        issuedAt: new Date(Date.now() - 3_600_000),
        expiresInSeconds: 900,
      });

      const responses = await Promise.all(
        [
          {},
          ...[foreign, expired, 'not-a-jwt'].map((token) => ({ authorization: `Bearer ${token}` })),
        ].map((headers) => fetch(`${gateway.url}/api/auth/me`, { headers })),
      );

      expect(responses.map((response) => response.status)).toEqual([401, 401, 401, 401]);
      expect(responses[0]?.headers.get('www-authenticate')).toBe('Bearer');
      expect(await responses[0]?.json()).toMatchObject({
        status: 401,
        detail: 'A bearer access token is required.',
      });
      expect(await responses[1]?.json()).toMatchObject({
        detail: 'The access token is invalid or expired.',
      });
      expect(identity.received).toEqual([]);
    });

    it('FR-GW04 FR-GW02: the upstream receives the generated X-Correlation-Id and the Authorization header', async () => {
      const token = await tokens.sign('user-1');

      const response = await fetch(`${gateway.url}/api/auth/me`, {
        headers: { authorization: `Bearer ${token}` },
      });

      const correlationId = response.headers.get('x-correlation-id');
      expect(correlationId).toMatch(UUID);
      expect(identity.received[0]?.headers['x-correlation-id']).toBe(correlationId);
      expect(identity.received[0]?.headers['authorization']).toBe(`Bearer ${token}`);
    });

    it('FR-GW04: propagates a well-formed X-Correlation-Id from the client and replaces a malformed one', async () => {
      const kept = await fetch(`${gateway.url}/api/auth/register`, {
        method: 'POST',
        headers: { 'x-correlation-id': 'client-trace-1' },
      });
      const replaced = await fetch(`${gateway.url}/api/auth/register`, {
        method: 'POST',
        headers: { 'x-correlation-id': 'bad id with spaces' },
      });

      expect(kept.headers.get('x-correlation-id')).toBe('client-trace-1');
      expect(identity.received[0]?.headers['x-correlation-id']).toBe('client-trace-1');
      expect(replaced.headers.get('x-correlation-id')).toMatch(UUID);
      expect(identity.received[1]?.headers['x-correlation-id']).toBe(
        replaced.headers.get('x-correlation-id'),
      );
    });

    it('FR-GW01: overrides forwarding headers chosen by the client and drops hop-by-hop headers', async () => {
      const status = await new Promise<number | undefined>((resolve, reject) => {
        const outgoing = httpRequest(`${gateway.url}/api/auth/register`, {
          method: 'POST',
          headers: {
            'x-forwarded-for': '1.2.3.4',
            connection: 'keep-alive, x-secret-hop',
            'x-secret-hop': 'internal',
          },
        });
        outgoing.on('response', (response) => {
          response.resume();
          resolve(response.statusCode);
        });
        outgoing.on('error', reject);
        outgoing.end();
      });

      expect(status).toBe(200);
      const headers = identity.received[0]?.headers;
      expect(headers?.['x-forwarded-for']).toBe('127.0.0.1');
      expect(headers?.['x-forwarded-proto']).toBe('http');
      expect(headers).not.toHaveProperty('x-secret-hop');
    });
  });

  describe('resilience', () => {
    it('NFR-GW02: answers 504 once the upstream timeout passes', async () => {
      identity.respondWith((_request, response) => {
        setTimeout(() => response.writeHead(200).end('{}'), 3_000).unref();
      });

      const startedAt = performance.now();
      const response = await fetch(`${gateway.url}/api/auth/register`, { method: 'POST' });
      const elapsed = performance.now() - startedAt;

      expect(response.status).toBe(504);
      expect(await response.json()).toMatchObject({
        status: 504,
        detail: 'The identity service did not respond in time.',
      });
      expect(elapsed).toBeGreaterThanOrEqual(450);
      expect(elapsed).toBeLessThan(2_000);
    });

    it('NFR-GW02: answers 504 when the response starts in time but its body stalls', async () => {
      identity.respondWith((_request, response) => {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.write('{"partial":');
      });

      const response = await fetch(`${gateway.url}/api/auth/register`, { method: 'POST' });

      expect(response.status).toBe(504);
    });

    it('NFR-GW02: answers 502 when the service cannot be reached', async () => {
      const url = await extraGateway({
        IDENTITY_URL: `http://127.0.0.1:${String(await closedPort())}`,
      });

      const response = await fetch(`${url}/api/auth/register`, { method: 'POST' });

      expect(response.status).toBe(502);
      expect(await response.json()).toMatchObject({
        detail: 'The identity service could not be reached.',
      });
    });

    it('NFR-GW02: opens the circuit after N failures: 503 and the upstream counter does not increase', async () => {
      const clock = new FixedClock(new Date());
      const url = await extraGateway({ GATEWAY_CIRCUIT_OPEN_MS: '30000' }, { clock });
      identity.respondWith((_request, response) => {
        response.writeHead(500).end();
      });
      const register = () => fetch(`${url}/api/auth/register`, { method: 'POST' });

      const failures = [await register(), await register(), await register()];
      const rejected = await register();
      const rejectedAgain = await register();

      expect(failures.map((response) => response.status)).toEqual([500, 500, 500]);
      expect(rejected.status).toBe(503);
      expect(rejected.headers.get('retry-after')).toBe('30');
      expect(await rejected.json()).toMatchObject({
        detail: 'The identity service is temporarily unavailable.',
      });
      expect(rejectedAgain.status).toBe(503);
      expect(identity.received).toHaveLength(3);

      identity.reset();
      clock.advanceBy(30_000);
      const probe = await register();
      const afterRecovery = await register();

      expect(probe.status).toBe(200);
      expect(afterRecovery.status).toBe(200);
      expect(identity.received).toHaveLength(2);
    });
  });

  describe('rate limiting', () => {
    it('NFR-GW01: the 11th login attempt within the minute gets 429 with Retry-After', async () => {
      const attempts = [];
      for (let i = 0; i < 10; i += 1) {
        attempts.push((await login(gateway.url)).status);
      }
      const eleventh = await login(gateway.url);

      expect(attempts).toEqual(Array.from({ length: 10 }, () => 200));
      expect(eleventh.status).toBe(429);
      expect(Number(eleventh.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
      expect(Number(eleventh.headers.get('retry-after'))).toBeLessThanOrEqual(60);
      expect(await eleventh.json()).toMatchObject({ status: 429, title: 'Too Many Requests' });
      expect(identity.received).toHaveLength(10);
      expect(await redis.pttl('gateway:rate-limit:login:ip:127.0.0.1')).toBeGreaterThan(0);
    });

    it('NFR-GW01: two gateway instances sharing Redis add up to the same login limit, even simultaneously', async () => {
      const second = await extraGateway();

      const responses = await Promise.all(
        [gateway.url, second].flatMap((url) => Array.from({ length: 8 }, () => login(url))),
      );
      const statuses = responses.map((response) => response.status);

      expect(statuses.filter((code) => code === 200)).toHaveLength(10);
      expect(statuses.filter((code) => code === 429)).toHaveLength(6);
      expect(identity.received).toHaveLength(10);
    });

    it('NFR-GW01: allows 100 requests per user per minute and rejects the 101st, other users unaffected', async () => {
      const first = await tokens.sign('user-1');
      const other = await tokens.sign('user-2');
      const me = (token: string) =>
        fetch(`${gateway.url}/api/auth/me`, { headers: { authorization: `Bearer ${token}` } });

      const statuses = (await Promise.all(Array.from({ length: 101 }, () => me(first)))).map(
        (response) => response.status,
      );

      expect(statuses.filter((code) => code === 200)).toHaveLength(100);
      expect(statuses.filter((code) => code === 429)).toHaveLength(1);
      expect((await me(other)).status).toBe(200);
    });

    it('NFR-GW06: behind a trusted proxy, each forwarded client gets its own login bucket', async () => {
      const url = await extraGateway({ GATEWAY_TRUSTED_PROXIES: '127.0.0.1' });
      const from = (client: string) => ({ 'x-forwarded-for': `6.6.6.6, ${client}` });

      const first = [];
      for (let i = 0; i < 11; i += 1) {
        first.push((await login(url, from('203.0.113.1'))).status);
      }
      const other = await login(url, from('203.0.113.2'));

      expect(first).toEqual([...Array.from({ length: 10 }, () => 200), 429]);
      expect(other.status).toBe(200);
      expect(identity.received.map((request) => request.headers['x-forwarded-for'])).toEqual([
        ...Array.from({ length: 10 }, () => '203.0.113.1'),
        '203.0.113.2',
      ]);
      expect(await redis.get('gateway:rate-limit:login:ip:203.0.113.1')).toBe('11');
      expect(await redis.get('gateway:rate-limit:login:ip:127.0.0.1')).toBeNull();
    });

    it('NFR-GW06: from an untrusted address the header is ignored and every client shares the socket bucket', async () => {
      const statuses = [];
      for (let i = 0; i < 11; i += 1) {
        statuses.push(
          (await login(gateway.url, { 'x-forwarded-for': `203.0.113.${String(i)}` })).status,
        );
      }

      expect(statuses).toEqual([...Array.from({ length: 10 }, () => 200), 429]);
      expect(await redis.get('gateway:rate-limit:login:ip:127.0.0.1')).toBe('11');
    });

    it('NFR-GW06: passes on the protocol a trusted proxy reports, and not one a client claims', async () => {
      const url = await extraGateway({ GATEWAY_TRUSTED_PROXIES: '127.0.0.1' });

      await login(url, { 'x-forwarded-proto': 'https' });
      await login(gateway.url, { 'x-forwarded-proto': 'https' });

      expect(identity.received.map((request) => request.headers['x-forwarded-proto'])).toEqual([
        'https',
        'http',
      ]);
    });

    it('NFR-GW07 NFR-G18: with Redis stopped, still limits logins per instance and stays ready, degraded', async () => {
      const unavailable = await connectGatewayRedis(redisUrl);
      unavailable.disconnect();
      const url = await extraGateway({}, { redis: unavailable });

      const statuses = [];
      for (let i = 0; i < 11; i += 1) {
        statuses.push((await login(url)).status);
      }
      const ready = await fetch(`${url}/health/ready`);

      expect(statuses).toEqual([...Array.from({ length: 10 }, () => 200), 429]);
      expect(identity.received).toHaveLength(10);
      expect(ready.status).toBe(200);
      expect(await ready.json()).toEqual({
        status: 'degraded',
        checks: { redis: 'down', broker: 'down' },
      });
    });

    it('NFR-GW07: with Redis hanging, stops waiting on it once the breaker opens, and counts in Redis again when it is back', async () => {
      const hanging = await startRedis();
      const admin = await connectRedis(hanging.getConnectionUrl());
      try {
        const url = await extraGateway(
          { GATEWAY_RATE_LIMIT_STORE_OPEN_MS: '1000' },
          { redis: await connectRedis(hanging.getConnectionUrl(), RATE_LIMIT_REDIS_OPTIONS) },
        );
        docker('pause', hanging.getId());

        const durations = [];
        const statuses = [];
        for (let i = 0; i < 6; i += 1) {
          const startedAt = performance.now();
          statuses.push((await login(url)).status);
          durations.push(performance.now() - startedAt);
        }
        docker('unpause', hanging.getId());

        expect(statuses).toEqual(Array.from({ length: 6 }, () => 200));
        // Each login counts in two buckets, so the breaker's third failure comes on the second
        // request: until then each bucket waits out the command timeout.
        expect(durations[0]).toBeGreaterThanOrEqual(2 * RATE_LIMIT_REDIS_OPTIONS.commandTimeout);
        expect(durations[1]).toBeGreaterThanOrEqual(RATE_LIMIT_REDIS_OPTIONS.commandTimeout);
        expect(Math.max(...durations.slice(2))).toBeLessThan(100);
        await eventually(async () => {
          await login(url);
          expect(Number(await admin.get('gateway:rate-limit:login:ip:127.0.0.1'))).toBeGreaterThan(
            0,
          );
        });
      } finally {
        admin.disconnect();
        docker('unpause', hanging.getId(), { allowFailure: true });
        await hanging.stop();
      }
    });
  });

  describe('HTTP hardening', () => {
    it('NFR-GW04: forwards a body of exactly 1 MB', async () => {
      const body = Buffer.alloc(MAX_BODY_BYTES, 'a');

      const response = await fetch(`${gateway.url}/api/auth/register`, { method: 'POST', body });

      expect(MAX_BODY_BYTES).toBe(1_048_576);
      expect(response.status).toBe(200);
      expect(identity.received[0]?.body.equals(body)).toBe(true);
    });

    it('NFR-GW04: rejects 1 MB + 1 byte with 413 without calling the upstream', async () => {
      const response = await fetch(`${gateway.url}/api/auth/register`, {
        method: 'POST',
        body: Buffer.alloc(MAX_BODY_BYTES + 1, 'a'),
      });

      expect(response.status).toBe(413);
      expect(response.headers.get('content-type')).toMatch(/^application\/problem\+json/);
      expect(identity.received).toEqual([]);
    });

    it('NFR-GW04: rejects a chunked body that grows past 1 MB', async () => {
      const status = await new Promise<number | undefined>((resolve, reject) => {
        const outgoing = httpRequest(`${gateway.url}/api/auth/register`, { method: 'POST' });
        outgoing.on('response', (response) => {
          response.resume();
          resolve(response.statusCode);
        });
        outgoing.on('error', reject);
        outgoing.write(Buffer.alloc(MAX_BODY_BYTES, 'a'));
        outgoing.end(Buffer.from('a'));
      });

      expect(status).toBe(413);
      expect(identity.received).toEqual([]);
    });

    it('NFR-GW04: sets the Helmet security headers and hides the framework', async () => {
      identity.respondWith((_request, response) => {
        response.writeHead(200, { 'x-powered-by': 'Express' }).end('{}');
      });

      const response = await fetch(`${gateway.url}/api/auth/register`, { method: 'POST' });

      expect(response.headers.get('x-content-type-options')).toBe('nosniff');
      expect(response.headers.get('strict-transport-security')).toMatch(/max-age=\d+/);
      expect(response.headers.get('x-frame-options')).toBe('SAMEORIGIN');
      expect(response.headers.get('content-security-policy')).toContain("default-src 'self'");
      expect(response.headers.get('x-powered-by')).toBeNull();
    });

    it('NFR-GW04: allows CORS only for the configured origin', async () => {
      const allowed = await fetch(`${gateway.url}/api/auth/register`, {
        method: 'OPTIONS',
        headers: {
          origin: ALLOWED_ORIGIN,
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'content-type,authorization',
        },
      });
      const denied = await fetch(`${gateway.url}/api/auth/register`, {
        method: 'POST',
        headers: { origin: 'https://evil.example' },
      });

      expect(allowed.status).toBe(204);
      expect(allowed.headers.get('access-control-allow-origin')).toBe(ALLOWED_ORIGIN);
      expect(allowed.headers.get('access-control-allow-methods')).toContain('POST');
      expect(denied.headers.get('access-control-allow-origin')).toBeNull();
      expect(identity.received).toHaveLength(1);
    });

    it('NFR-G18: reports itself live and ready with Redis up, the broker being away only degrading it', async () => {
      const live = await fetch(`${gateway.url}/health/live`);
      const ready = await fetch(`${gateway.url}/health/ready`);

      expect(live.status).toBe(200);
      expect(ready.status).toBe(200);
      expect(await ready.json()).toEqual({
        status: 'degraded',
        checks: { redis: 'up', broker: 'down' },
      });
    });
  });
});
