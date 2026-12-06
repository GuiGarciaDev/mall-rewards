import type { INestApplication } from '@nestjs/common';
import { createLogger, MemoryDestination } from '@mall/logger';
import { EventOutboxWriter, PostgresOutbox } from '@mall/messaging';
import { FixedClock, SequentialIdGenerator } from '@mall/testing';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { StartedRedisContainer } from '@testcontainers/redis';
import type { Redis } from 'ioredis';
import { createLocalJWKSet, decodeProtectedHeader, type JSONWebKeySet, jwtVerify } from 'jose';
import request from 'supertest';
import { EnsureAdmin } from '../src/application/use-cases';
import { Argon2PasswordHasher } from '../src/infra/crypto/crypto-adapters';
import type { PrismaClient } from '../src/infra/prisma/generated/client';
import { PrismaUserRepository } from '../src/infra/prisma/prisma-user.repository';
import { SigningKeySet } from '../src/infra/jwt/key-set';
import type { SigningKey } from '../src/infra/jwt/signing-key';
import {
  newSigningKey,
  queryRows,
  startApp,
  startDatabase,
  startRedisClient,
  testConfig,
  testSigningKey,
  truncateUsers,
  verifyArgon2Independently,
} from './support';

const PASSWORD = 'correct-horse-1';

/** Every key with its content, as text, so a test can search Redis for a value. */
async function dumpRedis(redis: Redis): Promise<string> {
  const keys = await redis.keys('*');
  const contents = await Promise.all(
    keys.map(async (key) =>
      (await redis.type(key)) === 'hash'
        ? JSON.stringify(await redis.hgetall(key))
        : JSON.stringify(await redis.smembers(key)),
    ),
  );
  return [...keys, ...contents].join('\n');
}

const customer = {
  name: 'Ana Silva',
  email: 'ana@example.com',
  cpf: '529.982.247-25',
  password: PASSWORD,
};

describe('identity service', () => {
  let database: { container: StartedPostgreSqlContainer; url: string; prisma: PrismaClient };
  let cache: { container: StartedRedisContainer; url: string; redis: Redis };
  let clock: FixedClock;
  let logs: MemoryDestination;
  let app: INestApplication;

  const http = () => request(app.getHttpServer());
  const register = (body: object = customer) => http().post('/auth/register').send(body);
  const login = (email = customer.email, password = PASSWORD) =>
    http().post('/auth/login').send({ email, password });
  const refresh = (refreshToken: string) => http().post('/auth/refresh').send({ refreshToken });
  const me = (accessToken: string) =>
    http().get('/auth/me').set('Authorization', `Bearer ${accessToken}`);

  beforeAll(async () => {
    [database, cache] = await Promise.all([startDatabase(), startRedisClient()]);
  });

  afterAll(async () => {
    await database.prisma.$disconnect();
    cache.redis.disconnect();
    await Promise.all([database.container.stop(), cache.container.stop()]);
  });

  beforeEach(async () => {
    await truncateUsers(database.url);
    await cache.redis.flushdb();
    clock = new FixedClock(new Date());
    logs = new MemoryDestination();
    app = await startApp(testConfig(database.url, cache.url), {
      clock,
      logger: createLogger({ service: 'identity', level: 'debug', destination: logs }),
    });
  });

  afterEach(async () => {
    await app.close();
  });

  describe('registration', () => {
    it('FR-ID01: registers a customer and stores the email normalized and the CPF as digits', async () => {
      const response = await register({ ...customer, email: 'Ana@Example.com' });

      expect(response.status).toBe(201);
      expect(response.body).toEqual({ id: expect.stringMatching(/^[0-9a-f-]{36}$/) as unknown });
      const rows = await queryRows(database.url, 'SELECT id, name, email, cpf, role FROM users');
      expect(rows).toEqual([
        {
          id: response.body.id,
          name: 'Ana Silva',
          email: 'ana@example.com',
          cpf: '52998224725',
          role: 'CUSTOMER',
        },
      ]);
    });

    it('NFR-ID01: stores an argon2id hash that does not contain the password', async () => {
      await register();

      const [row] = await queryRows<{ password_hash: string }>(
        database.url,
        'SELECT password_hash FROM users',
      );

      const hash = String(row?.password_hash);
      expect(hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
      expect(hash).not.toContain(PASSWORD);
      expect(verifyArgon2Independently(hash, PASSWORD)).toBe(true);
      expect(verifyArgon2Independently(hash, 'correct-horse-2')).toBe(false);
    });

    it('FR-ID01: two simultaneous registrations with the same email: exactly one 201 and one 409', async () => {
      const [first, second] = await Promise.all([
        register({ ...customer, cpf: '529.982.247-25' }),
        register({ ...customer, cpf: '111.444.777-35' }),
      ]);

      expect([first.status, second.status].sort()).toEqual([201, 409]);
      const conflict = [first, second].find(({ status }) => status === 409);
      expect(conflict?.headers['content-type']).toMatch(/^application\/problem\+json/);
      expect(conflict?.body).toMatchObject({
        status: 409,
        detail: 'An account with this email or CPF already exists.',
      });
      await expect(queryRows(database.url, 'SELECT id FROM users')).resolves.toHaveLength(1);
    });

    it('FR-ID01: the same CPF with a different email is a conflict', async () => {
      await register();

      const response = await register({
        ...customer,
        email: 'other@example.com',
        cpf: '52998224725',
      });

      expect(response.status).toBe(409);
    });

    it.each([
      ['an invalid CPF', { cpf: '529.982.247-26' }, 'The CPF is invalid.'],
      ['an invalid email', { email: 'ana@' }, 'The email address is invalid.'],
      [
        'a 7-character password',
        { password: 'abcdef1' },
        'The password does not meet the policy: too short.',
      ],
      [
        'a password without a digit',
        { password: 'abcdefgh' },
        'The password does not meet the policy: no digit.',
      ],
    ])('FR-ID02: rejects %s with 422 and stores nothing', async (_case, override, detail) => {
      const response = await register({ ...customer, ...override });

      expect(response.status).toBe(422);
      expect(response.body).toEqual({
        type: 'about:blank',
        title: 'Unprocessable Entity',
        status: 422,
        detail,
        instance: '/auth/register',
        correlationId: expect.any(String) as unknown,
      });
      await expect(queryRows(database.url, 'SELECT id FROM users')).resolves.toEqual([]);
    });

    it('FR-ID02: accepts a password with exactly 8 characters', async () => {
      const response = await register({ ...customer, password: 'abcdefg1' });

      expect(response.status).toBe(201);
    });

    it('FR-ID07: the role cannot be chosen at registration', async () => {
      const response = await register({ ...customer, role: 'ADMIN' });

      expect(response.status).toBe(400);
      expect(response.body.errors).toEqual([
        { field: 'role', messages: ['property role should not exist'] },
      ]);
      await expect(queryRows(database.url, 'SELECT id FROM users')).resolves.toEqual([]);
    });

    it('NFR-G11: rejects a body with missing or mistyped fields', async () => {
      const response = await register({ name: 'Ana', email: 42 });

      expect(response.status).toBe(400);
      expect(response.body.errors.map((error: { field: string }) => error.field)).toEqual([
        'email',
        'cpf',
        'password',
      ]);
    });
  });

  describe('login and tokens', () => {
    it('FR-ID03: returns a 15-minute RS256 access token and a 7-day refresh token', async () => {
      const { body: registered } = await register();

      const response = await login();

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        accessToken: expect.any(String) as unknown,
        refreshToken: expect.stringMatching(/^[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/) as unknown,
        tokenType: 'Bearer',
        expiresIn: 900,
        refreshExpiresIn: 604_800,
      });

      const jwks = (await http().get('/.well-known/jwks.json')).body as JSONWebKeySet;
      const { payload, protectedHeader } = await jwtVerify(
        response.body.accessToken,
        createLocalJWKSet(jwks),
        { algorithms: ['RS256'], currentDate: clock.now() },
      );
      expect(protectedHeader).toMatchObject({ alg: 'RS256', kid: jwks.keys[0]?.kid });
      expect(payload).toMatchObject({
        sub: registered.id,
        role: 'CUSTOMER',
        iss: 'mall-rewards-identity',
        aud: 'mall-rewards',
      });
      expect(Number(payload.exp) - Number(payload.iat)).toBe(900);
    });

    it('FR-ID10: publishes only the public part of the signing key, with its kid', async () => {
      const response = await http().get('/.well-known/jwks.json');

      expect(response.status).toBe(200);
      expect(response.headers['cache-control']).toBe('public, max-age=300');
      expect(response.body.keys).toHaveLength(1);
      expect(response.body.keys[0]).toEqual({
        kty: 'RSA',
        n: expect.any(String) as unknown,
        e: 'AQAB',
        kid: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) as unknown,
        alg: 'RS256',
        use: 'sig',
      });
      const { body } = await (await register(), login());
      expect(decodeProtectedHeader(body.accessToken).kid).toBe(response.body.keys[0].kid);
    });

    it('NFR-ID04: wrong password, unknown email and malformed email get the same 401 body', async () => {
      await register();

      const responses = await Promise.all([
        login(customer.email, 'wrong-pass-1'),
        login('nobody@example.com', PASSWORD),
        login('not-an-email', PASSWORD),
      ]);

      const bodies = responses.map(({ status, body }) => ({
        status,
        title: body.title,
        detail: body.detail,
      }));
      expect(bodies).toEqual(
        Array.from({ length: 3 }, () => ({
          status: 401,
          title: 'Unauthorized',
          detail: 'Invalid email or password.',
        })),
      );
    });

    it('FR-ID09: /auth/me returns the profile of the token owner', async () => {
      const { body: registered } = await register();
      const { body: tokens } = await login();

      const response = await me(tokens.accessToken);

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        id: registered.id,
        name: 'Ana Silva',
        email: 'ana@example.com',
        cpf: '529.982.247-25',
        role: 'CUSTOMER',
        createdAt: clock.now().toISOString(),
      });
    });

    it('FR-ID09: /auth/me requires a valid access token', async () => {
      const missing = await http().get('/auth/me');
      const invalid = await me('not-a-token');

      expect(missing.status).toBe(401);
      expect(invalid.status).toBe(401);
      expect(invalid.headers['content-type']).toMatch(/^application\/problem\+json/);
    });

    it('FR-ID03: the access token stops working at 15 minutes', async () => {
      await register();
      const { body: tokens } = await login();

      clock.advanceBy(15 * 60 * 1000 - 1000);
      expect((await me(tokens.accessToken)).status).toBe(200);

      clock.advanceBy(1000);
      expect((await me(tokens.accessToken)).status).toBe(401);
    });
  });

  describe('refresh tokens', () => {
    async function loggedIn(): Promise<{ accessToken: string; refreshToken: string }> {
      await register();
      return (await login()).body as { accessToken: string; refreshToken: string };
    }

    it('FR-ID04: refresh issues a new pair and the old refresh token is rejected', async () => {
      const first = await loggedIn();

      const rotated = await refresh(first.refreshToken);
      const replayed = await refresh(first.refreshToken);

      expect(rotated.status).toBe(200);
      expect(rotated.body.refreshToken).not.toBe(first.refreshToken);
      expect(rotated.body.refreshToken.split('.')[0]).toBe(first.refreshToken.split('.')[0]);
      expect((await me(rotated.body.accessToken)).status).toBe(200);
      expect(replayed.status).toBe(401);
      expect(replayed.body.detail).toBe('The refresh token is invalid or expired.');
    });

    it('FR-ID05: reusing a refresh token revokes the family, so the rotated token stops working too', async () => {
      const first = await loggedIn();
      const { body: rotated } = await refresh(first.refreshToken);

      expect((await refresh(first.refreshToken)).status).toBe(401);

      expect((await refresh(rotated.refreshToken)).status).toBe(401);
      await expect(cache.redis.keys('identity:refresh-session:*')).resolves.toEqual([]);
      expect(logs.records()).toContainEqual(
        expect.objectContaining({
          level: 'warn',
          message: 'refresh token reuse detected; session family revoked',
        }),
      );
    });

    it('FR-ID05: two simultaneous refreshes with the same token: one 200, one 401, and the family is revoked', async () => {
      const first = await loggedIn();

      const responses = await Promise.all([
        refresh(first.refreshToken),
        refresh(first.refreshToken),
      ]);

      expect(responses.map(({ status }) => status).sort()).toEqual([200, 401]);
      const winner = responses.find(({ status }) => status === 200);
      expect((await refresh(winner?.body.refreshToken as string)).status).toBe(401);
    });

    it('NFR-ID02: Redis holds only a hash of the refresh token, with a 7-day TTL', async () => {
      const first = await loggedIn();
      const { body: rotated } = await refresh(first.refreshToken);

      const keys = await cache.redis.keys('*');
      const everything = await dumpRedis(cache.redis);
      for (const token of [first.refreshToken, rotated.refreshToken]) {
        const secret = token.split('.')[1] as string;
        expect(everything).not.toContain(secret);
      }

      const sessionKeys = keys.filter((key) => key.startsWith('identity:refresh-session:'));
      expect(sessionKeys).toHaveLength(1);
      const ttl = await cache.redis.pttl(sessionKeys[0] as string);
      expect(ttl).toBeGreaterThan(7 * 24 * 60 * 60 * 1000 - 60_000);
      expect(ttl).toBeLessThanOrEqual(7 * 24 * 60 * 60 * 1000);
    });

    it('FR-ID03: the refresh token is rejected 7 days after it was issued', async () => {
      const first = await loggedIn();

      clock.advanceBy(7 * 24 * 60 * 60 * 1000);

      expect((await refresh(first.refreshToken)).status).toBe(401);
    });

    it('rejects a malformed refresh token with 401', async () => {
      expect((await refresh('garbage')).status).toBe(401);
    });
  });

  describe('logout', () => {
    it('FR-ID06: logout ends only the current session', async () => {
      await register();
      const { body: first } = await login();
      const { body: second } = await login();

      const response = await http().post('/auth/logout').send({ refreshToken: first.refreshToken });

      expect(response.status).toBe(204);
      expect((await refresh(first.refreshToken)).status).toBe(401);
      expect((await refresh(second.refreshToken)).status).toBe(200);
    });

    it('FR-ID06: logout-all ends every session of the user', async () => {
      await register();
      await register({ ...customer, email: 'bia@example.com', cpf: '111.444.777-35' });
      const { body: first } = await login();
      const { body: second } = await login();
      const { body: other } = await login('bia@example.com');

      const response = await http()
        .post('/auth/logout-all')
        .set('Authorization', `Bearer ${first.accessToken as string}`);

      expect(response.status).toBe(204);
      expect((await refresh(first.refreshToken)).status).toBe(401);
      expect((await refresh(second.refreshToken)).status).toBe(401);
      expect((await refresh(other.refreshToken)).status).toBe(200);
    });

    it('FR-ID06: logout-all requires an access token', async () => {
      expect((await http().post('/auth/logout-all')).status).toBe(401);
    });
  });

  describe('signing key rotation', () => {
    const RETENTION_MS = (900 + 300) * 1000;
    let active: SigningKey;
    let next: SigningKey;
    let afterNext: SigningKey;

    beforeAll(async () => {
      [active, next, afterNext] = await Promise.all([
        testSigningKey(),
        newSigningKey(),
        newSigningKey(),
      ]);
    });

    /** Restarts Identity on the same database and Redis with another set of keys. */
    async function restartWith(keys: SigningKeySet): Promise<void> {
      await app.close();
      app = await startApp(testConfig(database.url, cache.url), { clock, signingKeys: keys });
    }

    it('NFR-ID06: publishes the active key, then the next one, before the next one signs anything', async () => {
      await restartWith(new SigningKeySet(active, next, [], RETENTION_MS));

      const response = await http().get('/.well-known/jwks.json');
      const { body } = await (await register(), login());

      expect(response.body.keys.map((key: { kid: string }) => key.kid)).toEqual([
        active.kid,
        next.kid,
      ]);
      expect(decodeProtectedHeader(body.accessToken as string).kid).toBe(active.kid);
    });

    it('NFR-ID06: after a rotation, a token signed before it still works until its key retires, and new tokens use the next key', async () => {
      await restartWith(new SigningKeySet(active, next, [], RETENTION_MS));
      await register();
      const { body: before } = await login();
      await restartWith(
        new SigningKeySet(
          next,
          afterNext,
          [{ jwk: active.publicJwk, retiredAt: clock.now() }],
          RETENTION_MS,
        ),
      );
      const { body: after } = await login();

      const published = (await http().get('/.well-known/jwks.json')).body.keys.map(
        (key: { kid: string }) => key.kid,
      );
      const oldTokenWhileRetired = await me(before.accessToken as string);
      clock.advanceBy(RETENTION_MS);
      const keysOnceDropped = (await http().get('/.well-known/jwks.json')).body.keys.map(
        (key: { kid: string }) => key.kid,
      );
      const oldTokenOnceDropped = await me(before.accessToken as string);

      expect(published).toEqual([next.kid, afterNext.kid, active.kid]);
      expect(decodeProtectedHeader(after.accessToken as string).kid).toBe(next.kid);
      expect(oldTokenWhileRetired.status).toBe(200);
      expect(keysOnceDropped).toEqual([next.kid, afterNext.kid]);
      expect(oldTokenOnceDropped.status).toBe(401);
    });
  });

  describe('sessions', () => {
    const DAY = 24 * 60 * 60 * 1000;
    const loginFrom = (userAgent: string, email = customer.email) =>
      http().post('/auth/login').set('User-Agent', userAgent).send({ email, password: PASSWORD });
    const sessions = (accessToken: string) =>
      http().get('/auth/sessions').set('Authorization', `Bearer ${accessToken}`);
    const endSession = (accessToken: string, id: string) =>
      http().delete(`/auth/sessions/${id}`).set('Authorization', `Bearer ${accessToken}`);
    const sessionIdOf = (accessToken: string): unknown =>
      JSON.parse(Buffer.from(accessToken.split('.')[1] as string, 'base64url').toString()).sid;

    it('FR-ID14: lists the sessions of the caller with their user agent, flagging the current one', async () => {
      await register();
      const { body: phone } = await loginFrom('Phone/1');
      clock.advanceBy(60_000);
      const { body: laptop } = await loginFrom('Laptop/2');
      const startedAt = clock.now().toISOString();

      const response = await sessions(laptop.accessToken as string);

      expect(response.status).toBe(200);
      expect(response.body).toEqual([
        {
          id: sessionIdOf(laptop.accessToken as string),
          createdAt: startedAt,
          lastUsedAt: startedAt,
          userAgent: 'Laptop/2',
          current: true,
        },
        expect.objectContaining({
          id: sessionIdOf(phone.accessToken as string),
          userAgent: 'Phone/1',
          current: false,
        }) as unknown,
      ]);
    });

    it('FR-ID14: user A can neither see nor end a session of user B, which keeps working', async () => {
      await register();
      await register({ ...customer, email: 'bia@example.com', cpf: '111.444.777-35' });
      const { body: ana } = await loginFrom('Ana/1');
      const { body: bia } = await loginFrom('Bia/1', 'bia@example.com');
      const biaSession = sessionIdOf(bia.accessToken as string) as string;

      const listed = await sessions(ana.accessToken as string);
      const ended = await endSession(ana.accessToken as string, biaSession);

      expect(listed.body).toHaveLength(1);
      expect(listed.body[0]).toMatchObject({ userAgent: 'Ana/1' });
      expect(ended.status).toBe(404);
      expect(ended.headers['content-type']).toMatch(/^application\/problem\+json/);
      expect((await refresh(bia.refreshToken)).status).toBe(200);
    });

    it('FR-ID14: an ended session can no longer refresh, and the other sessions keep working', async () => {
      await register();
      const { body: first } = await loginFrom('Phone/1');
      const { body: second } = await loginFrom('Laptop/2');

      const ended = await endSession(
        second.accessToken as string,
        sessionIdOf(first.accessToken as string) as string,
      );

      expect(ended.status).toBe(204);
      expect((await refresh(first.refreshToken)).status).toBe(401);
      expect((await refresh(second.refreshToken)).status).toBe(200);
      expect((await sessions(second.accessToken as string)).body).toHaveLength(1);
    });

    it('FR-ID14: the sessions API requires an access token and a session id that is a UUID', async () => {
      await register();
      const { body } = await loginFrom('Phone/1');

      expect((await http().get('/auth/sessions')).status).toBe(401);
      expect(
        (await http().delete(`/auth/sessions/${String(sessionIdOf(body.accessToken as string))}`))
          .status,
      ).toBe(401);
      expect((await endSession(body.accessToken as string, 'not-a-uuid')).status).toBe(400);
    });

    it('NFR-ID07: a session refreshed every 6 days refreshes 1 ms before 30 days and fails at 30 days', async () => {
      await register();
      const start = clock.now().getTime();
      let { body: pair } = await loginFrom('Phone/1');
      for (const day of [6, 12, 18, 24]) {
        clock.set(new Date(start + day * DAY));
        ({ body: pair } = await refresh(pair.refreshToken as string));
      }
      clock.set(new Date(start + 30 * DAY - 1));
      const last = await refresh(pair.refreshToken as string);
      clock.advanceBy(1);

      const expired = await refresh(last.body.refreshToken as string);

      expect(last.status).toBe(200);
      expect(last.body.refreshExpiresIn).toBe(1);
      expect(expired.status).toBe(401);
    });
  });

  describe('progressive login delay', () => {
    it('FR-ID11: three wrong passwords cost nothing; the 4th attempt within 1 s gets 429 with Retry-After, and the right password works after it', async () => {
      await register();
      const failures = [];
      for (let attempt = 0; attempt < 3; attempt += 1) {
        failures.push((await login(customer.email, 'wrong-pass-1')).status);
      }

      const refused = await login();
      clock.advanceBy(1_000);
      const allowed = await login();

      expect(failures).toEqual([401, 401, 401]);
      expect(refused.status).toBe(429);
      expect(refused.headers['retry-after']).toBe('1');
      expect(refused.headers['content-type']).toMatch(/^application\/problem\+json/);
      expect(refused.body).toMatchObject({
        status: 429,
        detail: 'Too many failed sign-in attempts. Try again in 1 s.',
      });
      expect(allowed.status).toBe(200);
    });

    it('FR-ID11: of 10 simultaneous wrong passwords, exactly 3 are checked and 7 are told to wait', async () => {
      await register();

      const responses = await Promise.all(
        Array.from({ length: 10 }, () => login(customer.email, 'wrong-pass-1')),
      );

      const statuses = responses.map(({ status }) => status).sort();
      expect(statuses).toEqual([401, 401, 401, 429, 429, 429, 429, 429, 429, 429]);
    });

    it('NFR-ID04 FR-ID11: an email without an account is delayed with the same answer as one with an account', async () => {
      await register();
      for (const email of [customer.email, 'nobody@example.com']) {
        for (let attempt = 0; attempt < 3; attempt += 1) {
          await login(email, 'wrong-pass-1');
        }
      }

      const [known, unknown] = await Promise.all([login(), login('nobody@example.com')]);

      expect(unknown.status).toBe(known.status);
      expect(unknown.headers['retry-after']).toBe(known.headers['retry-after']);
      expect({ ...unknown.body, instance: null, correlationId: null }).toEqual({
        ...known.body,
        instance: null,
        correlationId: null,
      });
    });

    it('FR-ID11: Redis keeps the delay under a hash of the email, never the email itself', async () => {
      await register();
      await login(customer.email, 'wrong-pass-1');

      const dump = await dumpRedis(cache.redis);

      expect(dump).toMatch(/identity:login-attempts:[A-Za-z0-9_-]{43}/);
      expect(dump).not.toContain(customer.email);
    });
  });

  describe('admin seed', () => {
    it('FR-ID07: the seeded admin logs in with the ADMIN role, and seeding twice keeps one admin', async () => {
      const ensureAdmin = new EnsureAdmin(
        new PrismaUserRepository(
          database.prisma,
          new EventOutboxWriter(new PostgresOutbox(clock), new SequentialIdGenerator(), clock),
        ),
        new Argon2PasswordHasher(),
        { generate: () => '00000000-0000-4000-8000-00000000a001' },
        clock,
      );
      const admin = { name: 'Mall Admin', email: 'admin@mall.test', password: 'admin-pass-1' };

      await ensureAdmin.execute(admin);
      await ensureAdmin.execute(admin);

      await expect(
        queryRows(database.url, "SELECT email, cpf FROM users WHERE role = 'ADMIN'"),
      ).resolves.toEqual([{ email: 'admin@mall.test', cpf: null }]);
      const { body } = await login(admin.email, admin.password);
      const profile = await me(body.accessToken);
      expect(profile.body).toMatchObject({ role: 'ADMIN', cpf: null });
    });
  });

  describe('logs', () => {
    it('NFR-G13: passwords and tokens never reach the logs and the CPF is masked', async () => {
      await register();
      const { body: tokens } = await login();
      const { body: rotated } = await refresh(tokens.refreshToken);
      await me(rotated.accessToken);
      await http().post('/auth/logout').send({ refreshToken: rotated.refreshToken });
      await login(customer.email, 'wrong-pass-1');

      const output = logs.text();
      const secrets = [
        PASSWORD,
        'wrong-pass-1',
        tokens.accessToken,
        tokens.refreshToken,
        rotated.accessToken,
        rotated.refreshToken,
        (tokens.refreshToken as string).split('.')[1],
        '52998224725',
        '529.982.247',
      ];
      expect(secrets.filter((secret) => output.includes(secret as string))).toEqual([]);
      expect(output).toContain('***.***.***-25');
    });

    it('NFR-G15: every request log line is JSON with the correlationId of the request', async () => {
      await register().set('X-Correlation-Id', 'corr-register');
      await login().set('X-Correlation-Id', 'corr-login');

      const requestLines = logs
        .records()
        .filter((record) => record['message'] === 'request completed');
      expect(requestLines.map((record) => [record['path'], record['correlationId']])).toEqual([
        ['/auth/register', 'corr-register'],
        ['/auth/login', 'corr-login'],
      ]);
      expect(logs.records()).toContainEqual(
        expect.objectContaining({
          message: 'customer registered',
          correlationId: 'corr-register',
          service: 'identity',
        }),
      );
    });
  });

  describe('operations', () => {
    it('NFR-G18: /health/ready is 200 with the database and Redis, the broker being away only degrading it', async () => {
      const live = await http().get('/health/live');
      const ready = await http().get('/health/ready');

      expect(live.status).toBe(200);
      expect(ready.status).toBe(200);
      expect(ready.body).toEqual({
        status: 'degraded',
        checks: { database: 'up', redis: 'up', broker: 'down' },
      });
    });

    it('NFR-G21: serves the OpenAPI document generated from the controllers', async () => {
      const response = await http().get('/docs/json');

      expect(response.status).toBe(200);
      expect(Object.keys(response.body.paths).sort()).toEqual(
        [
          '/.well-known/jwks.json',
          '/auth/login',
          '/auth/logout',
          '/auth/logout-all',
          '/auth/me',
          '/auth/refresh',
          '/auth/register',
          '/auth/sessions',
          '/auth/sessions/{id}',
        ].sort(),
      );
      expect(response.body.components.schemas.RegisterCustomerRequest.required).toEqual([
        'name',
        'email',
        'cpf',
        'password',
      ]);
      expect(response.body.paths['/auth/me'].get.security).toEqual([{ bearer: [] }]);
      expect(response.body.paths['/auth/sessions/{id}'].delete.security).toEqual([{ bearer: [] }]);
    });
  });
});
