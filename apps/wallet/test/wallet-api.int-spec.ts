import type { INestApplication } from '@nestjs/common';
import { eventually, FixedClock, startRedis } from '@mall/testing';
import type { StartedRedisContainer } from '@testcontainers/redis';
import { Redis } from 'ioredis';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import {
  createTokenFactory,
  type Database,
  queryRows,
  startApp,
  startDatabase,
  testConfig,
  type TokenFactory,
} from './support';

const ADMIN = '00000000-0000-4000-8000-0000000000a1';
const START = new Date('2026-12-10T12:00:00.000Z');
const days = (n: number) => new Date(START.getTime() + n * 24 * 60 * 60 * 1000).toISOString();

describe('wallet HTTP API', () => {
  let database: Database;
  let redisContainer: StartedRedisContainer;
  let tokens: TokenFactory;
  let app: INestApplication;
  const clock = new FixedClock(START);
  let adminAuth: string;

  const http = () => request(app.getHttpServer());
  const as = (auth: string, call: request.Test) => call.set('Authorization', auth);

  async function customer(): Promise<{ id: string; auth: string }> {
    const id = randomUUID();
    return { id, auth: `Bearer ${await tokens.sign(id)}` };
  }

  function adjust(customerId: string, body: object, key: string | null = randomUUID()) {
    const call = as(adminAuth, http().post(`/wallet/admin/wallets/${customerId}/adjustments`));
    return (key === null ? call : call.set('Idempotency-Key', key)).send(body);
  }

  async function openWallet(customerId: string, points: number): Promise<void> {
    await queryRows(
      database.url,
      `INSERT INTO wallets (customer_id, balance, version, created_at, updated_at)
       VALUES ($1, 0, 0, now(), now())`,
      [customerId],
    );
    if (points > 0) {
      const response = await adjust(customerId, { points, reason: 'Opening balance' });
      expect(response.status).toBe(201);
    }
  }

  beforeAll(async () => {
    [database, redisContainer] = await Promise.all([startDatabase(), startRedis()]);
    tokens = await createTokenFactory(clock);
    adminAuth = `Bearer ${await tokens.sign(ADMIN, 'ADMIN')}`;
    app = await startApp(
      testConfig({
        WALLET_DATABASE_URL: database.url,
        WALLET_REDIS_URL: redisContainer.getConnectionUrl(),
      }),
      { prisma: database.prisma, accessTokenKeys: tokens.keys, clock },
    );
  });

  afterAll(async () => {
    await app.close();
    await Promise.all([database.container.stop(), redisContainer.stop()]);
  });

  beforeEach(() => {
    clock.set(START);
  });

  it('FR-WA08: a customer without a wallet yet sees a balance of 0 and an empty statement', async () => {
    const ana = await customer();

    const balance = await as(ana.auth, http().get('/wallet/me'));
    const statement = await as(ana.auth, http().get('/wallet/me/statement'));

    expect(balance.status).toBe(200);
    expect(balance.body).toEqual({ customerId: ana.id, balance: 0 });
    expect(statement.body).toEqual({ items: [], nextCursor: null });
  });

  it('FR-WA09: adjusts with a reason once per key, and the customer sees it', async () => {
    const ana = await customer();
    await openWallet(ana.id, 0);
    const key = randomUUID();

    const created = await adjust(ana.id, { points: 300, reason: 'Welcome bonus' }, key);
    const repeated = await adjust(ana.id, { points: 300, reason: 'Welcome bonus' }, key);
    const conflicting = await adjust(ana.id, { points: 301, reason: 'Welcome bonus' }, key);

    expect(created.status).toBe(201);
    expect(created.body).toEqual({
      id: expect.any(String) as string,
      type: 'ADJUSTMENT',
      points: 300,
      balanceAfter: 300,
      origin: { type: 'ADMIN', id: key },
      ruleId: null,
      multiplierHundredths: null,
      reason: 'Welcome bonus',
      occurredAt: START.toISOString(),
      recordedAt: START.toISOString(),
    });
    expect(repeated.status).toBe(200);
    expect(repeated.body).toEqual(created.body);
    expect(conflicting.status).toBe(409);
    await expect(
      queryRows<{ actor_id: string }>(
        database.url,
        'SELECT actor_id FROM ledger_entries WHERE customer_id = $1',
        [ana.id],
      ),
    ).resolves.toEqual([{ actor_id: ADMIN }]);
    const balance = await as(ana.auth, http().get('/wallet/me'));
    expect(balance.body).toEqual({ customerId: ana.id, balance: 300 });
  });

  it('FR-WA09 NFR-WA03: refuses an adjustment below zero, without reason or key, or of an unknown wallet', async () => {
    const ana = await customer();
    await openWallet(ana.id, 50);

    const below = await adjust(ana.id, { points: -51, reason: 'Too much' });
    const exact = await adjust(ana.id, { points: -50, reason: 'All of it' });
    const noReason = await adjust(ana.id, { points: 5, reason: '   ' });
    const zero = await adjust(ana.id, { points: 0, reason: 'Nothing' });
    const fraction = await adjust(ana.id, { points: 1.5, reason: 'Half' });
    const noKey = await adjust(ana.id, { points: 5, reason: 'No key' }, null);
    const badKey = await adjust(ana.id, { points: 5, reason: 'Bad key' }, 'not-a-uuid');
    const unknown = await adjust(randomUUID(), { points: 5, reason: 'Nobody' });

    expect(below.status).toBe(422);
    expect(exact.status).toBe(201);
    expect(exact.body).toMatchObject({ balanceAfter: 0 });
    expect(noReason.status).toBe(422);
    expect(zero.status).toBe(422);
    expect(fraction.status).toBe(400);
    expect(noKey.status).toBe(400);
    expect(badKey.status).toBe(400);
    expect(unknown.status).toBe(404);
  });

  it('FR-WA08: pages the statement with a cursor and filters it by type and period', async () => {
    const ana = await customer();
    await openWallet(ana.id, 0);
    const pointsOfEntries = [10, -1, 10, -1, 10];
    for (const [index, points] of pointsOfEntries.entries()) {
      clock.set(new Date(START.getTime() + (index + 1) * 60_000));
      await adjust(ana.id, { points, reason: `Entry ${String(index + 1)}` });
    }
    const statement = (query: string) => as(ana.auth, http().get(`/wallet/me/statement?${query}`));

    const first = await statement('limit=2');
    const second = await statement(`limit=2&cursor=${String(first.body.nextCursor)}`);
    const third = await statement(`limit=2&cursor=${String(second.body.nextCursor)}`);
    const period = await statement(
      `from=${new Date(START.getTime() + 2 * 60_000).toISOString()}&to=${new Date(START.getTime() + 4 * 60_000).toISOString()}`,
    );
    const credits = await statement('type=CREDIT');
    const adjustments = await statement('type=ADJUSTMENT&type=DEBIT');

    const reasons = (response: request.Response) =>
      (response.body as { items: { reason: string }[] }).items.map((item) => item.reason);
    expect(reasons(first)).toEqual(['Entry 5', 'Entry 4']);
    expect(reasons(second)).toEqual(['Entry 3', 'Entry 2']);
    expect(reasons(third)).toEqual(['Entry 1']);
    expect(third.body.nextCursor).toBeNull();
    expect(reasons(period)).toEqual(['Entry 3', 'Entry 2']);
    expect(credits.body.items).toEqual([]);
    expect(adjustments.body.items).toHaveLength(5);
    expect((await statement('cursor=bad')).status).toBe(400);
    expect((await statement('type=GIFT')).status).toBe(400);
    expect((await statement('limit=101')).status).toBe(400);
  });

  it('FR-WA09: the admin reads any wallet and statement; an unknown one is 404', async () => {
    const ana = await customer();
    await openWallet(ana.id, 40);

    const wallet = await as(adminAuth, http().get(`/wallet/admin/wallets/${ana.id}`));
    const statement = await as(adminAuth, http().get(`/wallet/admin/wallets/${ana.id}/statement`));
    const unknown = await as(adminAuth, http().get(`/wallet/admin/wallets/${randomUUID()}`));
    const unknownStatement = await as(
      adminAuth,
      http().get(`/wallet/admin/wallets/${randomUUID()}/statement`),
    );

    expect(wallet.body).toEqual({ customerId: ana.id, balance: 40 });
    expect(statement.body.items).toHaveLength(1);
    expect(unknown.status).toBe(404);
    expect(unknownStatement.status).toBe(404);
  });

  it('FR-WA09: customers reach only their own wallet, admins only the admin routes', async () => {
    const ana = await customer();

    expect((await as(ana.auth, http().get(`/wallet/admin/wallets/${ana.id}`))).status).toBe(403);
    expect((await as(ana.auth, http().get('/wallet/admin/earning-rules'))).status).toBe(403);
    expect((await as(adminAuth, http().get('/wallet/me'))).status).toBe(403);
    expect((await http().get('/wallet/me')).status).toBe(401);
  });

  it('FR-WA03: creates, lists, changes and deletes rules within what they may change', async () => {
    const rules = () => as(adminAuth, http().post('/wallet/admin/earning-rules'));
    const created = await rules().send({
      category: 'ELECTRONICS',
      multiplierHundredths: 300,
      validFrom: days(1),
      validUntil: days(4),
    });
    const overlapping = await rules().send({
      category: 'ELECTRONICS',
      multiplierHundredths: 200,
      validFrom: days(3),
      validUntil: null,
    });
    const past = await rules().send({
      category: 'BOOKS',
      multiplierHundredths: 200,
      validFrom: days(-1),
    });
    const unknownCategory = await rules().send({
      category: 'TOYS',
      multiplierHundredths: 200,
      validFrom: days(1),
    });
    const tooHigh = await rules().send({
      category: 'BOOKS',
      multiplierHundredths: 1_001,
      validFrom: days(1),
    });

    expect(created.status).toBe(201);
    expect(created.body).toEqual({
      id: expect.any(String) as string,
      category: 'ELECTRONICS',
      multiplierHundredths: 300,
      validFrom: days(1),
      validUntil: days(4),
    });
    expect(overlapping.status).toBe(409);
    expect(past.status).toBe(422);
    expect(unknownCategory.status).toBe(400);
    expect(tooHigh.status).toBe(422);

    const id = String(created.body.id);
    const rule = () => as(adminAuth, http().patch(`/wallet/admin/earning-rules/${id}`));
    expect((await rule().send({ multiplierHundredths: 250 })).body).toMatchObject({
      multiplierHundredths: 250,
    });
    clock.set(new Date(days(2)));
    expect((await rule().send({ multiplierHundredths: 100 })).status).toBe(409);
    expect((await rule().send({ validUntil: null })).body).toMatchObject({ validUntil: null });
    expect((await as(adminAuth, http().delete(`/wallet/admin/earning-rules/${id}`))).status).toBe(
      409,
    );
    const listed = await as(
      adminAuth,
      http().get('/wallet/admin/earning-rules?category=ELECTRONICS'),
    );
    expect(listed.body).toEqual([
      {
        id,
        category: 'ELECTRONICS',
        multiplierHundredths: 250,
        validFrom: days(1),
        validUntil: null,
      },
    ]);

    const future = await rules().send({
      category: 'FOOD',
      multiplierHundredths: 150,
      validFrom: days(10),
    });
    const removed = await as(
      adminAuth,
      http().delete(`/wallet/admin/earning-rules/${String(future.body.id)}`),
    );
    expect(removed.status).toBe(204);
    expect(
      (await as(adminAuth, http().get(`/wallet/admin/earning-rules/${String(future.body.id)}`)))
        .status,
    ).toBe(404);
  });

  it('NFR-WA04: a balance read from the cache reflects a credit right after it', async () => {
    const ana = await customer();
    await openWallet(ana.id, 10);
    const redis = new Redis(redisContainer.getConnectionUrl());

    expect((await as(ana.auth, http().get('/wallet/me'))).body).toMatchObject({ balance: 10 });
    expect(await redis.hget(`wallet:balance:${ana.id}`, 'balance')).toBe('10');
    await adjust(ana.id, { points: 25, reason: 'Credit' });

    expect((await as(ana.auth, http().get('/wallet/me'))).body).toMatchObject({ balance: 35 });
    expect(await redis.hget(`wallet:balance:${ana.id}`, 'balance')).toBe('35');
    redis.disconnect();
  });

  it('NFR-G18: is ready with the broker away, reporting it as degraded', async () => {
    // The order of the tests is random: this may run before the cache client has connected.
    const response = await eventually(async () => {
      const ready = await http().get('/health/ready');
      expect(ready.body).toMatchObject({ checks: { cache: 'up' } });
      return ready;
    });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      status: 'degraded',
      checks: { database: 'up', cache: 'up', broker: 'down' },
    });
  });
});
