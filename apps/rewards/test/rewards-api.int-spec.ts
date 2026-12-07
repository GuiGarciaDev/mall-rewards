import type { INestApplication } from '@nestjs/common';
import { EventOutboxWriter, MongoInbox, MongoOutbox } from '@mall/messaging';
import { eventually, FixedClock, startRedis } from '@mall/testing';
import type { StartedRedisContainer } from '@testcontainers/redis';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { ConfirmDebit } from '../src/application/redemptions';
import { CryptoVoucherCodes } from '../src/infra/crypto-voucher-codes';
import { MongoTransactions } from '../src/infra/mongo/mongo-repositories';
import {
  clearDatabase,
  createTokenFactory,
  type Database,
  dbOf,
  outboxTypes,
  startApp,
  startDatabase,
  testConfig,
  type TokenFactory,
} from './support';

const ADMIN = '00000000-0000-4000-8000-0000000000a1';
const START = new Date('2026-12-10T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const later = (ms: number) => new Date(START.getTime() + ms);

interface RewardBody {
  id: string;
  stock: number;
  pointsCost: number;
}

describe('rewards HTTP API', () => {
  let database: Database;
  let redisContainer: StartedRedisContainer;
  let tokens: TokenFactory;
  let app: INestApplication;
  let adminAuth: string;
  let confirmDebit: ConfirmDebit;
  const clock = new FixedClock(START);
  const ids = { generate: () => randomUUID() };

  const http = () => request(app.getHttpServer());
  const as = (auth: string, call: request.Test) => call.set('Authorization', auth);

  async function customer(): Promise<{ id: string; auth: string }> {
    const id = randomUUID();
    return { id, auth: `Bearer ${await tokens.sign(id)}` };
  }

  const parking = (overrides: object = {}) => ({
    type: 'PARKING',
    title: '3 hours of parking',
    hours: 3,
    pointsCost: 200,
    stock: 5,
    displayFrom: later(-DAY).toISOString(),
    fundedBy: 'MALL',
    ...overrides,
  });

  async function createReward(body: object): Promise<RewardBody> {
    const response = await as(adminAuth, http().post('/rewards/admin/rewards')).send(body);
    expect(response.status).toBe(201);
    return response.body as RewardBody;
  }

  function redeem(auth: string, rewardId: string, key: string | null = randomUUID()) {
    const call = as(auth, http().post('/rewards/redemptions'));
    return (key === null ? call : call.set('Idempotency-Key', key)).send({ rewardId });
  }

  async function addStore(storeId: string, active: boolean): Promise<void> {
    await database.models.stores.create({
      _id: storeId,
      name: 'Bookworm',
      category: 'BOOKS',
      active,
      revision: 1,
    });
  }

  /** What the debit consumer does when the Wallet confirms the points. */
  async function issueVoucher(redemptionId: string, customerId: string): Promise<string> {
    await confirmDebit.execute({
      redemptionId,
      customerId,
      message: { consumer: 'test', messageId: randomUUID() },
    });
    const redemption = await database.models.redemptions.findById(redemptionId).lean();
    return String(redemption?.voucherId);
  }

  async function codeOf(voucherId: string): Promise<string> {
    return String((await database.models.vouchers.findById(voucherId).lean())?.code);
  }

  beforeAll(async () => {
    [database, redisContainer] = await Promise.all([startDatabase(), startRedis()]);
    tokens = await createTokenFactory(clock);
    adminAuth = `Bearer ${await tokens.sign(ADMIN, 'ADMIN')}`;
    app = await startApp(
      testConfig({
        REWARDS_MONGO_URL: database.url,
        REWARDS_REDIS_URL: redisContainer.getConnectionUrl(),
      }),
      { models: database.models, accessTokenKeys: tokens.keys, clock },
    );
    const db = dbOf(database.models);
    confirmDebit = new ConfirmDebit(
      new MongoTransactions(
        database.models,
        new EventOutboxWriter(new MongoOutbox(db, clock), ids, clock),
        new MongoInbox(db, clock),
      ),
      new CryptoVoucherCodes(),
      ids,
      clock,
    );
  });

  afterAll(async () => {
    await app.close();
    await Promise.all([database.container.stop(), redisContainer.stop()]);
  });

  beforeEach(async () => {
    clock.set(START);
    await clearDatabase(database.models);
  });

  it('FR-RW01: an admin adds a reward of each type, with the fields of its type only', async () => {
    const storeId = randomUUID();
    await addStore(storeId, true);

    const created = await as(adminAuth, http().post('/rewards/admin/rewards')).send(
      parking({ displayUntil: later(10 * DAY).toISOString() }),
    );
    const cinema = await as(adminAuth, http().post('/rewards/admin/rewards')).send(
      parking({ type: 'CINEMA', hours: undefined, tickets: 2, title: 'Two tickets' }),
    );
    const discount = await as(adminAuth, http().post('/rewards/admin/rewards')).send(
      parking({
        type: 'STORE_DISCOUNT',
        hours: undefined,
        storeId,
        percentOff: 15,
        fundedBy: 'STORE',
        title: '15% off books',
      }),
    );

    expect(created.status).toBe(201);
    expect(created.body).toEqual({
      id: expect.any(String) as string,
      type: 'PARKING',
      title: '3 hours of parking',
      description: '',
      pointsCost: 200,
      stock: 5,
      hours: 3,
      tickets: null,
      storeId: null,
      percentOff: null,
      storeName: null,
      fundedBy: 'MALL',
      displayFrom: later(-DAY).toISOString(),
      displayUntil: later(10 * DAY).toISOString(),
      active: true,
    });
    expect(cinema.body).toMatchObject({ type: 'CINEMA', tickets: 2, hours: null });
    expect(discount.body).toMatchObject({
      type: 'STORE_DISCOUNT',
      storeId,
      percentOff: 15,
      storeName: 'Bookworm',
      fundedBy: 'STORE',
    });
    const read = await as(
      adminAuth,
      http().get(`/rewards/admin/rewards/${String(created.body.id)}`),
    );
    expect(read.body).toEqual(created.body);
    await expect(database.models.rewards.countDocuments()).resolves.toBe(3);
  });

  it('FR-RW01: refuses fields of another type, missing or out-of-range ones, and unknown stores', async () => {
    const refused = await Promise.all([
      as(adminAuth, http().post('/rewards/admin/rewards')).send(parking({ tickets: 2 })),
      as(adminAuth, http().post('/rewards/admin/rewards')).send(parking({ hours: undefined })),
      as(adminAuth, http().post('/rewards/admin/rewards')).send(parking({ hours: 25 })),
      as(adminAuth, http().post('/rewards/admin/rewards')).send(parking({ pointsCost: 0 })),
      as(adminAuth, http().post('/rewards/admin/rewards')).send(parking({ fundedBy: 'STORE' })),
      as(adminAuth, http().post('/rewards/admin/rewards')).send(
        parking({ type: 'STORE_DISCOUNT', hours: undefined, storeId: randomUUID(), percentOff: 5 }),
      ),
    ]);
    const boundary = await as(adminAuth, http().post('/rewards/admin/rewards')).send(
      parking({ hours: 24 }),
    );

    expect(refused.map((response) => response.status)).toEqual([422, 422, 422, 422, 422, 422]);
    expect(refused[0].body).toMatchObject({
      detail: 'Invalid reward: tickets do not apply to PARKING.',
    });
    expect(boundary.status).toBe(201);
    await expect(database.models.rewards.countDocuments()).resolves.toBe(1);
  });

  it('FR-RW01: only an admin manages the catalog, and a customer reads only the catalog', async () => {
    const ana = await customer();
    const reward = await createReward(parking());

    const asCustomer = await Promise.all([
      as(ana.auth, http().post('/rewards/admin/rewards')).send(parking()),
      as(ana.auth, http().get('/rewards/admin/rewards')),
      as(ana.auth, http().patch(`/rewards/admin/rewards/${reward.id}`)).send({ title: 'Mine' }),
      as(ana.auth, http().post(`/rewards/admin/rewards/${reward.id}/stock-adjustments`)).send({
        delta: 100,
      }),
      as(ana.auth, http().post('/rewards/admin/vouchers/validate')).send({ code: 'ABCDEFGHJKMN' }),
    ]);
    const anonymous = await http().get('/rewards/catalog');
    const catalog = await as(ana.auth, http().get('/rewards/catalog'));

    expect(asCustomer.map((response) => response.status)).toEqual([403, 403, 403, 403, 403]);
    expect(anonymous.status).toBe(401);
    expect(catalog.status).toBe(200);
    await expect(database.models.rewards.findById(reward.id).lean()).resolves.toMatchObject({
      title: '3 hours of parking',
      stock: 5,
    });
  });

  it('FR-RW01: a change keeps the type and the stock, and checks the fields of the type', async () => {
    const reward = await createReward(parking());

    const changed = await as(adminAuth, http().patch(`/rewards/admin/rewards/${reward.id}`)).send({
      title: '4 hours of parking',
      hours: 4,
      pointsCost: 250,
      displayUntil: later(DAY).toISOString(),
    });
    const foreign = await as(adminAuth, http().patch(`/rewards/admin/rewards/${reward.id}`)).send({
      percentOff: 10,
    });
    const unknown = await as(
      adminAuth,
      http().patch(`/rewards/admin/rewards/${randomUUID()}`),
    ).send({ title: 'Nothing' });

    expect(changed.status).toBe(200);
    expect(changed.body).toMatchObject({
      type: 'PARKING',
      title: '4 hours of parking',
      hours: 4,
      pointsCost: 250,
      stock: 5,
      displayUntil: later(DAY).toISOString(),
    });
    expect(foreign.status).toBe(422);
    expect(unknown.status).toBe(404);
    await expect(database.models.rewards.findById(reward.id).lean()).resolves.toMatchObject({
      hours: 4,
      pointsCost: 250,
      stock: 5,
    });
  });

  it('FR-RW01 NFR-RW03: the stock moves by adjustments that never take it below zero', async () => {
    const reward = await createReward(parking({ stock: 2 }));
    const adjust = (delta: number) =>
      as(adminAuth, http().post(`/rewards/admin/rewards/${reward.id}/stock-adjustments`)).send({
        delta,
      });

    const below = await adjust(-3);
    const zero = await adjust(0);
    const emptied = await adjust(-2);
    const refilled = await adjust(7);

    expect(below.status).toBe(409);
    expect(zero.status).toBe(422);
    expect(emptied.status).toBe(200);
    expect(emptied.body).toMatchObject({ stock: 0 });
    expect(refilled.body).toMatchObject({ stock: 7 });
    await expect(database.models.rewards.findById(reward.id).lean()).resolves.toMatchObject({
      stock: 7,
    });
  });

  it('FR-RW03: the catalog shows what is displayed now, in stock and active, cheapest first', async () => {
    const ana = await customer();
    const closedStore = randomUUID();
    await addStore(closedStore, false);
    const cheap = await createReward(parking({ pointsCost: 100, title: 'Cheap' }));
    const dear = await createReward(
      parking({ type: 'CINEMA', hours: undefined, tickets: 1, pointsCost: 900, title: 'Dear' }),
    );
    await createReward(parking({ stock: 0, title: 'Sold out' }));
    await createReward(parking({ displayFrom: later(DAY).toISOString(), title: 'Later' }));
    await createReward(
      parking({
        displayUntil: START.toISOString(),
        displayFrom: later(-2 * DAY).toISOString(),
        title: 'Over',
      }),
    );
    const hidden = await createReward(parking({ title: 'Hidden' }));
    await as(adminAuth, http().patch(`/rewards/admin/rewards/${hidden.id}`)).send({
      active: false,
    });
    await database.models.rewards.collection.insertOne({
      _id: randomUUID() as never,
      type: 'STORE_DISCOUNT',
      title: 'Closed store',
      description: '',
      storeId: closedStore,
      percentOff: 10,
      pointsCost: 50,
      stock: 3,
      displayFrom: later(-DAY),
      displayUntil: null,
      fundedBy: 'STORE',
      active: true,
      createdBy: ADMIN,
      createdAt: START,
      updatedAt: START,
    });

    const catalog = await as(ana.auth, http().get('/rewards/catalog'));
    const cinemaOnly = await as(ana.auth, http().get('/rewards/catalog?type=CINEMA'));
    const affordable = await as(ana.auth, http().get('/rewards/catalog?maxPointsCost=100'));
    const paged = await as(ana.auth, http().get('/rewards/catalog?pageSize=1&page=2'));
    const detail = await as(ana.auth, http().get(`/rewards/catalog/${cheap.id}`));
    const hiddenDetail = await as(ana.auth, http().get(`/rewards/catalog/${hidden.id}`));
    const everything = await as(adminAuth, http().get('/rewards/admin/rewards?pageSize=50'));

    expect(catalog.body).toMatchObject({ page: 1, pageSize: 20, total: 2 });
    expect((catalog.body as { items: RewardBody[] }).items.map((item) => item.id)).toEqual([
      cheap.id,
      dear.id,
    ]);
    expect((cinemaOnly.body as { items: RewardBody[] }).items.map((item) => item.id)).toEqual([
      dear.id,
    ]);
    expect((affordable.body as { items: RewardBody[] }).items.map((item) => item.id)).toEqual([
      cheap.id,
    ]);
    expect(paged.body).toMatchObject({ page: 2, pageSize: 1, total: 2, items: [{ id: dear.id }] });
    expect(detail.body).toMatchObject({ id: cheap.id, title: 'Cheap' });
    expect(hiddenDetail.status).toBe(404);
    expect(everything.body).toMatchObject({ total: 7 });
  });

  it('FR-RW03: refuses an unknown filter value or page size', async () => {
    const ana = await customer();

    const statuses = await Promise.all(
      ['type=BOWLING', 'maxPointsCost=0', 'pageSize=51', 'page=0', 'storeId=nope'].map(
        async (query) => (await as(ana.auth, http().get(`/rewards/catalog?${query}`))).status,
      ),
    );
    const largest = await as(ana.auth, http().get('/rewards/catalog?pageSize=50'));

    expect(statuses).toEqual([400, 400, 400, 400, 400]);
    expect(largest.status).toBe(200);
  });

  it('FR-RW05 NFR-RW04: a redemption is requested once per key and asks the Wallet for the points', async () => {
    const ana = await customer();
    const reward = await createReward(parking({ stock: 2 }));
    const key = randomUUID();

    const created = await redeem(ana.auth, reward.id, key);
    const replayed = await redeem(ana.auth, reward.id, key.toUpperCase());

    expect(created.status).toBe(202);
    expect(created.body).toEqual({
      id: expect.any(String) as string,
      rewardId: reward.id,
      title: '3 hours of parking',
      pointsCost: 200,
      status: 'PENDING_DEBIT',
      failureReason: null,
      voucherId: null,
      requestedAt: START.toISOString(),
      settledAt: null,
    });
    expect(replayed.status).toBe(200);
    expect(replayed.body).toEqual(created.body);
    await expect(database.models.rewards.findById(reward.id).lean()).resolves.toMatchObject({
      stock: 1,
    });
    await expect(database.models.redemptions.countDocuments()).resolves.toBe(1);
    await expect(outboxTypes(database.models)).resolves.toEqual(['DebitRequested']);
    const read = await as(ana.auth, http().get(`/rewards/redemptions/${String(created.body.id)}`));
    expect(read.body).toEqual(created.body);
  });

  it('FR-RW05 NFR-RW04: refuses a request without a key, a reused key, and what cannot be redeemed', async () => {
    const ana = await customer();
    const reward = await createReward(parking({ stock: 1 }));
    const other = await createReward(parking({ title: 'Other' }));
    const inactive = await createReward(parking({ title: 'Inactive' }));
    await as(adminAuth, http().patch(`/rewards/admin/rewards/${inactive.id}`)).send({
      active: false,
    });
    const key = randomUUID();
    await redeem(ana.auth, reward.id, key);

    const noKey = await redeem(ana.auth, reward.id, null);
    const badKey = await redeem(ana.auth, reward.id, 'not-a-uuid');
    const reused = await redeem(ana.auth, other.id, key);
    const soldOut = await redeem(ana.auth, reward.id);
    const unavailable = await redeem(ana.auth, inactive.id);
    const unknown = await redeem(ana.auth, randomUUID());
    const byAdmin = await redeem(adminAuth, other.id);

    expect([noKey, badKey].map((response) => response.status)).toEqual([400, 400]);
    expect(reused.status).toBe(409);
    expect(soldOut.status).toBe(409);
    expect(unavailable.status).toBe(422);
    expect(unknown.status).toBe(404);
    expect(byAdmin.status).toBe(403);
    await expect(database.models.redemptions.countDocuments()).resolves.toBe(1);
    await expect(database.models.rewards.findById(other.id).lean()).resolves.toMatchObject({
      stock: 5,
    });
  });

  it('FR-RW05: a customer sees only their own redemptions', async () => {
    const [ana, bia] = await Promise.all([customer(), customer()]);
    const reward = await createReward(parking());
    const created = await redeem(ana.auth, reward.id);

    const foreign = await as(
      bia.auth,
      http().get(`/rewards/redemptions/${String(created.body.id)}`),
    );

    expect(foreign.status).toBe(404);
  });

  it('FR-RW06 FR-RW10: an issued voucher is listed, read and drawn as a QR code by its owner only', async () => {
    const [ana, bia] = await Promise.all([customer(), customer()]);
    const reward = await createReward(parking());
    const created = await redeem(ana.auth, reward.id);
    const voucherId = await issueVoucher(String(created.body.id), ana.id);

    const redemption = await as(
      ana.auth,
      http().get(`/rewards/redemptions/${String(created.body.id)}`),
    );
    const list = await as(ana.auth, http().get('/rewards/vouchers'));
    const detail = await as(ana.auth, http().get(`/rewards/vouchers/${voucherId}`));
    const qr = await as(ana.auth, http().get(`/rewards/vouchers/${voucherId}/qr`));
    const foreign = await as(bia.auth, http().get(`/rewards/vouchers/${voucherId}`));
    const foreignQr = await as(bia.auth, http().get(`/rewards/vouchers/${voucherId}/qr`));
    const othersList = await as(bia.auth, http().get('/rewards/vouchers'));

    expect(redemption.body).toMatchObject({
      status: 'ISSUED',
      voucherId,
      settledAt: START.toISOString(),
    });
    expect(detail.body).toEqual({
      id: voucherId,
      code: expect.stringMatching(
        /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/,
      ) as string,
      status: 'ISSUED',
      redemptionId: created.body.id,
      rewardId: reward.id,
      type: 'PARKING',
      title: '3 hours of parking',
      hours: 3,
      tickets: null,
      storeId: null,
      percentOff: null,
      fundedBy: 'MALL',
      issuedAt: START.toISOString(),
      expiresAt: later(30 * DAY).toISOString(),
      usedAt: null,
    });
    expect(list.body).toEqual({ items: [detail.body], page: 1, pageSize: 20, total: 1 });
    expect(qr.status).toBe(200);
    expect(qr.headers['content-type']).toMatch(/^image\/svg\+xml/);
    expect(qr.headers['cache-control']).toBe('private, no-store');
    expect(String(qr.body)).toMatch(/^<svg [^>]*xmlns="http:\/\/www.w3.org\/2000\/svg"/);
    expect(foreign.status).toBe(404);
    expect(foreignQr.status).toBe(404);
    expect(othersList.body).toMatchObject({ items: [], total: 0 });
  });

  it('FR-RW09 FR-RW11: an admin validates a voucher once; a second use is refused', async () => {
    const ana = await customer();
    const reward = await createReward(parking());
    const created = await redeem(ana.auth, reward.id);
    const voucherId = await issueVoucher(String(created.body.id), ana.id);
    const code = await codeOf(voucherId);
    clock.set(later(DAY));

    const used = await as(adminAuth, http().post('/rewards/admin/vouchers/validate')).send({
      code: `${code.slice(0, 4).toLowerCase()}-${code.slice(4, 8)} ${code.slice(8)}`,
    });
    const again = await as(adminAuth, http().post('/rewards/admin/vouchers/validate')).send({
      code,
    });
    const unknown = await as(adminAuth, http().post('/rewards/admin/vouchers/validate')).send({
      code: 'ZZZZ-ZZZZ-ZZZZ',
    });
    const listed = await as(ana.auth, http().get('/rewards/vouchers?status=USED'));

    expect(used.status).toBe(200);
    expect(used.body).toMatchObject({
      id: voucherId,
      status: 'USED',
      usedAt: later(DAY).toISOString(),
    });
    expect(again.status).toBe(409);
    expect(unknown.status).toBe(404);
    expect(listed.body).toMatchObject({ total: 1, items: [{ id: voucherId, status: 'USED' }] });
    await expect(database.models.vouchers.findById(voucherId).lean()).resolves.toMatchObject({
      usedAt: later(DAY),
      usedBy: ADMIN,
    });
  });

  it('FR-RW09: a voucher is valid until just before 30 days, then expired and refused', async () => {
    const ana = await customer();
    const reward = await createReward(parking({ stock: 2 }));
    const first = await redeem(ana.auth, reward.id);
    const second = await redeem(ana.auth, reward.id);
    const lastInstant = await issueVoucher(String(first.body.id), ana.id);
    const expired = await issueVoucher(String(second.body.id), ana.id);

    clock.set(later(30 * DAY - 1));
    const inTime = await as(adminAuth, http().post('/rewards/admin/vouchers/validate')).send({
      code: await codeOf(lastInstant),
    });
    clock.set(later(30 * DAY));
    const late = await as(adminAuth, http().post('/rewards/admin/vouchers/validate')).send({
      code: await codeOf(expired),
    });
    const listed = await as(ana.auth, http().get('/rewards/vouchers?status=EXPIRED'));

    expect(inTime.status).toBe(200);
    expect(late.status).toBe(422);
    expect(listed.body).toMatchObject({ total: 1, items: [{ id: expired, status: 'EXPIRED' }] });
    await expect(database.models.vouchers.findById(expired).lean()).resolves.toMatchObject({
      usedAt: null,
    });
  });

  it('NFR-G18: is ready with the broker away, reporting it as degraded', async () => {
    const response = await eventually(async () => {
      const ready = await http().get('/health/ready');
      expect(ready.body).toMatchObject({ checks: { lock: 'up' } });
      return ready;
    });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      status: 'degraded',
      checks: { database: 'up', lock: 'up', broker: 'down' },
    });
  });
});
