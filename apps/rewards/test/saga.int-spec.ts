import type { INestApplication } from '@nestjs/common';
import {
  createEnvelope,
  EVENTS_EXCHANGE,
  type MessageContract,
  type PayloadOf,
  PointsDebited,
  StoreRegistered,
  StoreUpdated,
  UserRegistered,
} from '@mall/contracts';
import { deadLetterQueueOf } from '@mall/messaging';
import { eventually, FixedClock, metricSample, startRabbitMq, startRedis } from '@mall/testing';
import type { StartedRabbitMQContainer } from '@testcontainers/rabbitmq';
import type { StartedRedisContainer } from '@testcontainers/redis';
import amqp, { type Channel, type ChannelModel, type GetMessage } from 'amqplib';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import {
  type Database as WalletDatabase,
  queryRows,
  startApp as startWalletApp,
  startDatabase as startWalletDatabase,
  testConfig as walletConfig,
} from '../../wallet/test/support';
import { DEBITS_QUEUE } from '../src/infra/messaging/topology';
import {
  createTokenFactory,
  type Database,
  outboxTypes,
  startApp,
  startDatabase,
  testConfig,
  type TokenFactory,
} from './support';

const ADMIN = '00000000-0000-4000-8000-0000000000a1';
const START = new Date('2026-12-10T12:00:00.000Z');
const TIMEOUT_MS = 2_000;
const COST = 200;

interface Redemption {
  id: string;
  status: string;
  failureReason: string | null;
}

/** The redemption saga with the real Wallet on the other side of the broker (FR-RW05–08). */
describe('the redemption saga', () => {
  let rewards: Database;
  let wallet: WalletDatabase;
  let redis: StartedRedisContainer;
  let rabbit: StartedRabbitMQContainer;
  let broker: ChannelModel;
  let channel: Channel;
  let tokens: TokenFactory;
  let rewardsApp: INestApplication;
  let walletApp: INestApplication;
  let adminAuth: string;
  const clock = new FixedClock(START);

  const http = () => request(rewardsApp.getHttpServer());
  const as = (auth: string, call: request.Test) => call.set('Authorization', auth);

  /** How many redemptions settled with this outcome, from the service's own /metrics (NFR-G17). */
  async function settledAs(outcome: string): Promise<number> {
    const { text } = await http().get('/metrics');
    return metricSample(text, 'rewards_redemptions_settled_total', { outcome }) ?? 0;
  }

  function publish<Contract extends MessageContract>(
    contract: Contract,
    payload: PayloadOf<Contract>,
  ): void {
    const eventId = randomUUID();
    const envelope = createEnvelope(contract, payload, {
      eventId,
      occurredAt: clock.now(),
      correlationId: 'saga',
    });
    channel.publish(EVENTS_EXCHANGE, contract.type, Buffer.from(JSON.stringify(envelope)), {
      messageId: eventId,
      type: contract.type,
      persistent: true,
    });
  }

  async function connected(app: INestApplication): Promise<void> {
    await eventually(async () => {
      const ready = await request(app.getHttpServer()).get('/health/ready');
      expect(ready.body).toMatchObject({ checks: { broker: 'up' } });
    });
  }

  async function startWallet(): Promise<void> {
    walletApp = await startWalletApp(
      walletConfig({
        WALLET_DATABASE_URL: wallet.url,
        WALLET_REDIS_URL: redis.getConnectionUrl(),
        WALLET_RABBITMQ_URL: rabbit.getAmqpUrl(),
      }),
      { prisma: wallet.prisma, accessTokenKeys: tokens.keys, clock },
    );
    await connected(walletApp);
  }

  async function balanceOf(customerId: string): Promise<number> {
    const [row] = await queryRows<{ balance: string }>(
      wallet.url,
      'SELECT balance::text FROM wallets WHERE customer_id = $1',
      [customerId],
    );
    return Number(row?.balance);
  }

  async function entriesOf(customerId: string): Promise<string[]> {
    const rows = await queryRows<{ type: string; points: string }>(
      wallet.url,
      'SELECT type, points::text FROM ledger_entries WHERE customer_id = $1 ORDER BY sequence',
      [customerId],
    );
    return rows.map((row) => `${row.type} ${row.points}`);
  }

  /** A registered customer whose wallet holds `points`. */
  async function customer(points: number): Promise<{ id: string; auth: string }> {
    const id = randomUUID();
    publish(UserRegistered, {
      userId: id,
      role: 'CUSTOMER',
      cpf: null,
      registeredAt: clock.now().toISOString(),
    });
    await eventually(async () => {
      await expect(balanceOf(id)).resolves.toBe(0);
    });
    if (points > 0) {
      const credited = await request(walletApp.getHttpServer())
        .post(`/wallet/admin/wallets/${id}/adjustments`)
        .set('Authorization', adminAuth)
        .set('Idempotency-Key', randomUUID())
        .send({ points, reason: 'Opening balance' });
      expect(credited.status).toBe(201);
    }
    return { id, auth: `Bearer ${await tokens.sign(id)}` };
  }

  async function createReward(stock: number): Promise<string> {
    const response = await as(adminAuth, http().post('/rewards/admin/rewards')).send({
      type: 'PARKING',
      title: '3 hours of parking',
      hours: 3,
      pointsCost: COST,
      stock,
      displayFrom: new Date(START.getTime() - 1).toISOString(),
      fundedBy: 'MALL',
    });
    expect(response.status).toBe(201);
    return String(response.body.id);
  }

  function redeem(auth: string, rewardId: string, key: string = randomUUID()) {
    return as(auth, http().post('/rewards/redemptions'))
      .set('Idempotency-Key', key)
      .send({ rewardId });
  }

  async function settled(auth: string, redemptionId: string): Promise<Redemption> {
    return eventually(async () => {
      const response = await as(auth, http().get(`/rewards/redemptions/${redemptionId}`));
      expect(response.body).not.toMatchObject({ status: 'PENDING_DEBIT' });
      return response.body as Redemption;
    });
  }

  async function stockOf(rewardId: string): Promise<number | undefined> {
    return (await rewards.models.rewards.findById(rewardId).lean())?.stock;
  }

  async function deadLetter(): Promise<GetMessage> {
    const message = await channel.get(deadLetterQueueOf(DEBITS_QUEUE), { noAck: true });
    if (message === false) {
      throw new Error('nothing in the DLQ of the debits yet');
    }
    return message;
  }

  beforeAll(async () => {
    [rewards, wallet, redis, rabbit] = await Promise.all([
      startDatabase(),
      startWalletDatabase(),
      startRedis(),
      startRabbitMq(),
    ]);
    tokens = await createTokenFactory(clock);
    adminAuth = `Bearer ${await tokens.sign(ADMIN, 'ADMIN')}`;
    broker = await amqp.connect(rabbit.getAmqpUrl());
    channel = await broker.createChannel();
    await channel.assertExchange(EVENTS_EXCHANGE, 'topic', { durable: true });
    rewardsApp = await startApp(
      testConfig({
        REWARDS_MONGO_URL: rewards.url,
        REWARDS_REDIS_URL: redis.getConnectionUrl(),
        REWARDS_RABBITMQ_URL: rabbit.getAmqpUrl(),
        REDEMPTION_TIMEOUT_MS: String(TIMEOUT_MS),
        REWARDS_RETRY_WINDOW_MS: '1',
      }),
      { models: rewards.models, accessTokenKeys: tokens.keys, clock },
    );
    await Promise.all([connected(rewardsApp), startWallet()]);
  });

  afterAll(async () => {
    await Promise.all([rewardsApp.close(), walletApp.close()]);
    await broker.close();
    await Promise.all([
      rewards.container.stop(),
      wallet.container.stop(),
      redis.stop(),
      rabbit.stop(),
    ]);
  });

  beforeEach(() => {
    clock.set(START);
  });

  it('FR-RW05 FR-RW06 NFR-RW03 NFR-G17: ten customers at once for a stock of three get exactly three vouchers', async () => {
    const rewardId = await createReward(3);
    const issuedBefore = await settledAs('issued');
    const customers = await Promise.all(Array.from({ length: 10 }, () => customer(500)));

    const responses = await Promise.all(customers.map(({ auth }) => redeem(auth, rewardId)));

    const accepted = customers.filter((_customer, index) => responses[index]?.status === 202);
    expect(responses.map((response) => response.status).sort()).toEqual([
      ...Array.from({ length: 3 }, () => 202),
      ...Array.from({ length: 7 }, () => 409),
    ]);
    const outcomes = await Promise.all(
      accepted.map(({ auth }) => {
        const response = responses[customers.findIndex((each) => each.auth === auth)];
        return settled(auth, String(response?.body.id));
      }),
    );
    expect(outcomes.map((outcome) => outcome.status)).toEqual(['ISSUED', 'ISSUED', 'ISSUED']);
    await expect(stockOf(rewardId)).resolves.toBe(0);
    await expect(
      rewards.models.vouchers.countDocuments({ 'reward.rewardId': rewardId }),
    ).resolves.toBe(3);
    const balances = await Promise.all(customers.map(({ id }) => balanceOf(id)));
    expect(balances.sort((a, b) => a - b)).toEqual([
      ...Array.from({ length: 3 }, () => 500 - COST),
      ...Array.from({ length: 7 }, () => 500),
    ]);
    await eventually(async () => {
      expect(await settledAs('issued')).toBe(issuedBefore + 3);
    });
  });

  it('NFR-RW04: the same key sent twice at once makes one redemption and one debit', async () => {
    const rewardId = await createReward(5);
    const ana = await customer(500);
    const key = randomUUID();

    const [first, second] = await Promise.all([
      redeem(ana.auth, rewardId, key),
      redeem(ana.auth, rewardId, key),
    ]);

    expect([first.status, second.status].sort()).toEqual([200, 202]);
    expect(second.body.id).toBe(first.body.id);
    await expect(settled(ana.auth, String(first.body.id))).resolves.toMatchObject({
      status: 'ISSUED',
    });
    await expect(rewards.models.redemptions.countDocuments({ customerId: ana.id })).resolves.toBe(
      1,
    );
    await expect(stockOf(rewardId)).resolves.toBe(4);
    await expect(entriesOf(ana.id)).resolves.toEqual(['ADJUSTMENT 500', `DEBIT -${String(COST)}`]);
  });

  it('FR-RW07 NFR-G17: a balance short of the cost fails the redemption and gives the unit back', async () => {
    const rewardId = await createReward(1);
    const ana = await customer(COST - 1);
    const failedBefore = await settledAs('insufficient_balance');

    const response = await redeem(ana.auth, rewardId);

    expect(response.status).toBe(202);
    await expect(settled(ana.auth, String(response.body.id))).resolves.toMatchObject({
      status: 'FAILED',
      failureReason: 'INSUFFICIENT_BALANCE',
    });
    await expect(stockOf(rewardId)).resolves.toBe(1);
    await expect(rewards.models.vouchers.countDocuments({ customerId: ana.id })).resolves.toBe(0);
    await expect(balanceOf(ana.id)).resolves.toBe(COST - 1);
    await eventually(async () => {
      expect(await settledAs('insufficient_balance')).toBe(failedBefore + 1);
    });
  });

  it('FR-RW08 NFR-G17: with the Wallet away the redemption times out; its late debit is then reversed', async () => {
    const rewardId = await createReward(1);
    const ana = await customer(500);
    const [timedOutBefore, reversedBefore] = [
      await settledAs('timeout'),
      await settledAs('reversed'),
    ];
    await walletApp.close();

    const response = await redeem(ana.auth, rewardId);
    const redemptionId = String(response.body.id);
    clock.advanceBy(TIMEOUT_MS);
    await expect(
      as(ana.auth, http().get(`/rewards/redemptions/${redemptionId}`)),
    ).resolves.toMatchObject({ body: { status: 'PENDING_DEBIT' } });
    clock.advanceBy(1);

    await expect(settled(ana.auth, redemptionId)).resolves.toMatchObject({
      status: 'FAILED',
      failureReason: 'TIMEOUT',
    });
    await expect(stockOf(rewardId)).resolves.toBe(1);

    await startWallet();
    await eventually(async () => {
      await expect(entriesOf(ana.id)).resolves.toEqual([
        'ADJUSTMENT 500',
        `DEBIT -${String(COST)}`,
        `REVERSAL ${String(COST)}`,
      ]);
    });
    await expect(balanceOf(ana.id)).resolves.toBe(500);
    await expect(rewards.models.redemptions.findById(redemptionId).lean()).resolves.toMatchObject({
      status: 'FAILED',
      failureReason: 'TIMEOUT',
      voucherId: null,
      cancelledAt: expect.any(Date) as Date,
    });
    await expect(stockOf(rewardId)).resolves.toBe(1);
    await expect(outboxTypes(rewards.models)).resolves.toEqual(
      expect.arrayContaining(['DebitRequested', 'RedemptionCancelled']),
    );
    await eventually(async () => {
      expect(await settledAs('timeout')).toBe(timedOutBefore + 1);
    });
    await eventually(async () => {
      expect(await settledAs('reversed')).toBe(reversedBefore + 1);
    });
  });

  it('FR-RW07: a debit for a redemption that failed for the balance goes to the DLQ', async () => {
    const rewardId = await createReward(1);
    const ana = await customer(0);
    const response = await redeem(ana.auth, rewardId);
    const redemptionId = String(response.body.id);
    await settled(ana.auth, redemptionId);

    publish(PointsDebited, {
      redemptionId,
      customerId: ana.id,
      points: COST,
      entryId: randomUUID(),
      debitedAt: clock.now().toISOString(),
    });

    const dead = await eventually(deadLetter);
    expect(JSON.parse(dead.content.toString())).toMatchObject({ payload: { redemptionId } });
    await expect(rewards.models.redemptions.findById(redemptionId).lean()).resolves.toMatchObject({
      status: 'FAILED',
      failureReason: 'INSUFFICIENT_BALANCE',
      cancelledAt: null,
    });
    await expect(stockOf(rewardId)).resolves.toBe(1);
  });

  it('FR-RW04: keeps the newest copy of each store, and hides the discounts of a closed one', async () => {
    const storeId = randomUUID();
    const ana = await customer(0);
    const snapshot = {
      storeId,
      name: 'Bookworm',
      cnpj: '11222333000181',
      category: 'BOOKS',
      active: true,
      occurredAt: clock.now().toISOString(),
    };
    publish(StoreRegistered, { ...snapshot, revision: 1 });
    await eventually(async () => {
      await expect(rewards.models.stores.findById(storeId).lean()).resolves.toMatchObject({
        revision: 1,
      });
    });
    const created = await as(adminAuth, http().post('/rewards/admin/rewards')).send({
      type: 'STORE_DISCOUNT',
      title: '15% off books',
      storeId,
      percentOff: 15,
      pointsCost: COST,
      stock: 3,
      displayFrom: new Date(START.getTime() - 1).toISOString(),
      fundedBy: 'STORE',
    });
    const discountId = String(created.body.id);

    publish(StoreUpdated, { ...snapshot, name: 'Bookworm & Co', active: false, revision: 3 });
    publish(StoreUpdated, { ...snapshot, name: 'Stale', active: true, revision: 2 });

    await eventually(async () => {
      await expect(rewards.models.stores.findById(storeId).lean()).resolves.toEqual({
        _id: storeId,
        name: 'Bookworm & Co',
        category: 'BOOKS',
        active: false,
        revision: 3,
      });
    });
    const catalog = await as(ana.auth, http().get(`/rewards/catalog?storeId=${storeId}`));
    const redeemed = await redeem(ana.auth, discountId);
    expect(catalog.body).toMatchObject({ items: [], total: 0 });
    expect(redeemed.status).toBe(422);
    await expect(stockOf(discountId)).resolves.toBe(3);
  });
});
