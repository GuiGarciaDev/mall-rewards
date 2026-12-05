import type { INestApplication } from '@nestjs/common';
import {
  contractOf,
  createEnvelope,
  DebitRequested,
  type Envelope,
  EVENTS_EXCHANGE,
  type MessageContract,
  type PayloadOf,
  PointsDebited,
  PointsDebitRejected,
  PurchaseApproved,
  RedemptionCancelled,
  UserRegistered,
} from '@mall/contracts';
import { deadLetterQueueOf } from '@mall/messaging';
import { eventually, FixedClock, startRabbitMq, startRedis } from '@mall/testing';
import type { StartedRabbitMQContainer } from '@testcontainers/rabbitmq';
import type { StartedRedisContainer } from '@testcontainers/redis';
import amqp, { type Channel, type ChannelModel, type GetMessage } from 'amqplib';
import { Redis } from 'ioredis';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { Ledger } from '../src/application/ports';
import { PURCHASES_QUEUE, REDEMPTIONS_QUEUE } from '../src/infra/messaging/topology';
import {
  createTokenFactory,
  type Database,
  queryRows,
  startApp,
  startDatabase,
  testConfig,
  type TokenFactory,
} from './support';

const EVENTS_QUEUE = 'test.wallet-events';
const ADMIN = '00000000-0000-4000-8000-0000000000a1';

describe('the wallet through the broker', () => {
  let database: Database;
  let redis: StartedRedisContainer;
  let rabbit: StartedRabbitMQContainer;
  let broker: ChannelModel;
  let channel: Channel;
  let tokens: TokenFactory;
  let app: INestApplication;
  const clock = new FixedClock(new Date('2026-12-10T12:00:00.000Z'));
  /** Purchases whose credit commits and then fails once, as a crash before the ack would. */
  const crashAfterCommit = new Set<string>();
  const received: Envelope[] = [];

  function publish<Contract extends MessageContract>(
    contract: Contract,
    payload: PayloadOf<Contract>,
    eventId: string = randomUUID(),
  ): void {
    const envelope = createEnvelope(contract, payload, {
      eventId,
      occurredAt: clock.now(),
      correlationId: 'wallet-flow',
    });
    channel.publish(EVENTS_EXCHANGE, contract.type, Buffer.from(JSON.stringify(envelope)), {
      messageId: eventId,
      type: contract.type,
      persistent: true,
    });
  }

  async function events(type: string, redemptionId: string): Promise<Envelope[]> {
    for (;;) {
      const message = await channel.get(EVENTS_QUEUE, { noAck: true });
      if (message === false) {
        return received.filter(
          (event) =>
            event.eventType === type &&
            (event.payload as { redemptionId?: string }).redemptionId === redemptionId,
        );
      }
      const body = JSON.parse(message.content.toString()) as Envelope;
      received.push(contractOf(body.eventType)?.envelope.parse(body) ?? body);
    }
  }

  async function registered(): Promise<string> {
    const customerId = randomUUID();
    publish(UserRegistered, {
      userId: customerId,
      role: 'CUSTOMER',
      cpf: null,
      registeredAt: clock.now().toISOString(),
    });
    await eventually(async () => {
      expect(await balanceRow(customerId)).toEqual({ balance: '0' });
    });
    return customerId;
  }

  async function balanceRow(customerId: string) {
    const [row] = await queryRows<{ balance: string }>(
      database.url,
      'SELECT balance::text FROM wallets WHERE customer_id = $1',
      [customerId],
    );
    return row ?? null;
  }

  async function entries(customerId: string) {
    return queryRows<{ type: string; points: string; balance_after: string }>(
      database.url,
      `SELECT type, points::text, balance_after::text FROM ledger_entries
        WHERE customer_id = $1 ORDER BY sequence`,
      [customerId],
    );
  }

  function approve(customerId: string, amountCents: number, category = 'FOOD', eventId?: string) {
    const purchaseId = randomUUID();
    publish(
      PurchaseApproved,
      {
        purchaseId,
        customerId,
        storeId: randomUUID(),
        category,
        amountCents,
        approvedAt: clock.now().toISOString(),
      },
      eventId,
    );
    return purchaseId;
  }

  async function deadLetter(queue: string): Promise<GetMessage> {
    const message = await channel.get(deadLetterQueueOf(queue), { noAck: true });
    if (message === false) {
      throw new Error(`nothing in the DLQ of ${queue} yet`);
    }
    return message;
  }

  async function reachesBalance(customerId: string, balance: string) {
    await eventually(async () => {
      expect(await balanceRow(customerId)).toEqual({ balance });
    });
  }

  beforeAll(async () => {
    [database, redis, rabbit] = await Promise.all([startDatabase(), startRedis(), startRabbitMq()]);
    tokens = await createTokenFactory(clock);
    broker = await amqp.connect(rabbit.getAmqpUrl());
    channel = await broker.createChannel();
    await channel.assertExchange(EVENTS_EXCHANGE, 'topic', { durable: true });
    await channel.assertQueue(EVENTS_QUEUE, { durable: true });
    for (const contract of [PointsDebited, PointsDebitRejected]) {
      await channel.bindQueue(EVENTS_QUEUE, EVENTS_EXCHANGE, contract.type);
    }
    app = await startApp(
      testConfig({
        WALLET_DATABASE_URL: database.url,
        WALLET_REDIS_URL: redis.getConnectionUrl(),
        WALLET_RABBITMQ_URL: rabbit.getAmqpUrl(),
        WALLET_RETRY_WINDOW_MS: '1',
      }),
      {
        prisma: database.prisma,
        accessTokenKeys: tokens.keys,
        clock,
        decorateLedger: (ledger: Ledger): Ledger => ({
          open: (customerId, now) => ledger.open(customerId, now),
          findWallet: (customerId) => ledger.findWallet(customerId),
          findByOrigin: (type, origin) => ledger.findByOrigin(type, origin),
          statement: (customerId, query) => ledger.statement(customerId, query),
          post: async (posting, options) => {
            const result = await ledger.post(posting, options);
            if (crashAfterCommit.delete(posting.origin.id)) {
              throw new Error('crashed after the commit, before the ack');
            }
            return result;
          },
        }),
      },
    );
    await eventually(async () => {
      const ready = await request(app.getHttpServer()).get('/health/ready');
      if ((ready.body as { checks: { broker: string } }).checks.broker !== 'up') {
        throw new Error('not connected to the broker yet');
      }
    });
  });

  afterAll(async () => {
    await app.close();
    await broker.close();
    await Promise.all([database.container.stop(), redis.stop(), rabbit.stop()]);
  });

  it('FR-WA01: opens the wallet of a registered customer, and of no admin', async () => {
    const admin = randomUUID();
    publish(UserRegistered, {
      userId: admin,
      role: 'ADMIN',
      cpf: null,
      registeredAt: clock.now().toISOString(),
    });

    const customerId = await registered();

    await expect(balanceRow(customerId)).resolves.toEqual({ balance: '0' });
    await expect(balanceRow(admin)).resolves.toBeNull();
  });

  it('FR-WA02 FR-WA03 FR-WA04: credits an approved purchase under the rule in force, read through the API', async () => {
    const customerId = await registered();
    const auth = `Bearer ${await tokens.sign(customerId)}`;
    const adminAuth = `Bearer ${await tokens.sign(ADMIN, 'ADMIN')}`;
    const rule = await request(app.getHttpServer())
      .post('/wallet/admin/earning-rules')
      .set('Authorization', adminAuth)
      .send({
        category: 'BEAUTY',
        multiplierHundredths: 200,
        validFrom: clock.now().toISOString(),
      });
    expect(rule.status).toBe(201);

    approve(customerId, 999, 'BEAUTY');
    approve(customerId, 999, 'FOOD');

    await reachesBalance(customerId, '28');
    const [row] = await queryRows<{ rule_id: string | null; multiplier_hundredths: number }>(
      database.url,
      `SELECT rule_id, multiplier_hundredths FROM ledger_entries
        WHERE customer_id = $1 AND points = 19`,
      [customerId],
    );
    expect(row).toEqual({ rule_id: rule.body.id as string, multiplier_hundredths: 200 });
    const balance = await request(app.getHttpServer()).get('/wallet/me').set('Authorization', auth);
    expect(balance.body).toEqual({ customerId, balance: 28 });
  });

  it('FR-WA01 FR-WA02: credits a purchase that arrives before the customer is registered', async () => {
    const customerId = randomUUID();

    approve(customerId, 5_000);

    await reachesBalance(customerId, '50');
    await expect(entries(customerId)).resolves.toEqual([
      { type: 'CREDIT', points: '50', balance_after: '50' },
    ]);
  });

  it('NFR-WA04: a cached balance read → a purchase credited → the next read reflects the credit', async () => {
    const customerId = await registered();
    const auth = `Bearer ${await tokens.sign(customerId)}`;
    const readBalance = async () =>
      (await request(app.getHttpServer()).get('/wallet/me').set('Authorization', auth)).body as {
        balance: number;
      };
    const cache = new Redis(redis.getConnectionUrl());
    expect(await readBalance()).toMatchObject({ balance: 0 });
    expect(await cache.hget(`wallet:balance:${customerId}`, 'version')).toBe('0');

    approve(customerId, 7_700);

    await eventually(async () => {
      expect(await readBalance()).toMatchObject({ balance: 77 });
    });
    expect(await cache.hget(`wallet:balance:${customerId}`, 'version')).toBe('1');
    cache.disconnect();
  });

  it('NFR-WA01: the same PurchaseApproved published twice produces one entry', async () => {
    const customerId = await registered();
    const eventId = randomUUID();
    const purchaseId = randomUUID();
    const payload = {
      purchaseId,
      customerId,
      storeId: randomUUID(),
      category: 'FOOD',
      amountCents: 10_000,
      approvedAt: clock.now().toISOString(),
    };

    publish(PurchaseApproved, payload, eventId);
    publish(PurchaseApproved, payload, eventId);
    publish(PurchaseApproved, payload);

    await reachesBalance(customerId, '100');
    // Give the copies time to be consumed, then check nothing moved.
    approve(customerId, 100);
    await reachesBalance(customerId, '101');
    await expect(entries(customerId)).resolves.toHaveLength(2);
  });

  it('NFR-WA01: a failure after the commit and before the ack → redelivered → still a single entry', async () => {
    const customerId = await registered();
    const purchaseId = randomUUID();
    crashAfterCommit.add(purchaseId);

    publish(PurchaseApproved, {
      purchaseId,
      customerId,
      storeId: randomUUID(),
      category: 'FOOD',
      amountCents: 4_200,
      approvedAt: clock.now().toISOString(),
    });

    await reachesBalance(customerId, '42');
    await eventually(() => {
      expect(crashAfterCommit.has(purchaseId)).toBe(false);
    });
    approve(customerId, 100);
    await reachesBalance(customerId, '43');
    await expect(entries(customerId)).resolves.toEqual([
      { type: 'CREDIT', points: '42', balance_after: '42' },
      { type: 'CREDIT', points: '1', balance_after: '43' },
    ]);
    const dead = await channel.checkQueue(deadLetterQueueOf(PURCHASES_QUEUE));
    expect(dead.messageCount).toBe(0);
  });

  it('FR-WA06: debits a redemption and publishes PointsDebited', async () => {
    const customerId = await registered();
    approve(customerId, 10_000);
    await reachesBalance(customerId, '100');
    const redemptionId = randomUUID();

    publish(DebitRequested, {
      redemptionId,
      customerId,
      points: 60,
      requestedAt: clock.now().toISOString(),
    });

    const [debited] = await eventually(async () => {
      const found = await events('PointsDebited', redemptionId);
      expect(found).toHaveLength(1);
      return found;
    });
    expect(debited?.payload).toEqual({
      redemptionId,
      customerId,
      points: 60,
      entryId: expect.any(String) as string,
      debitedAt: clock.now().toISOString(),
    });
    await expect(balanceRow(customerId)).resolves.toEqual({ balance: '40' });
  });

  it('FR-WA06: rejects a debit beyond the balance with PointsDebitRejected', async () => {
    const customerId = await registered();
    approve(customerId, 1_000);
    await reachesBalance(customerId, '10');
    const redemptionId = randomUUID();

    publish(DebitRequested, {
      redemptionId,
      customerId,
      points: 11,
      requestedAt: clock.now().toISOString(),
    });

    const [rejected] = await eventually(async () => {
      const found = await events('PointsDebitRejected', redemptionId);
      expect(found).toHaveLength(1);
      return found;
    });
    expect(rejected?.payload).toEqual({
      redemptionId,
      customerId,
      reason: 'INSUFFICIENT_BALANCE',
      rejectedAt: clock.now().toISOString(),
    });
    await expect(balanceRow(customerId)).resolves.toEqual({ balance: '10' });
    await expect(events('PointsDebited', redemptionId)).resolves.toEqual([]);
  });

  it('FR-WA07: a cancelled redemption is reversed and the balance restored', async () => {
    const customerId = await registered();
    approve(customerId, 10_000);
    await reachesBalance(customerId, '100');
    const redemptionId = randomUUID();
    publish(DebitRequested, {
      redemptionId,
      customerId,
      points: 70,
      requestedAt: clock.now().toISOString(),
    });
    await reachesBalance(customerId, '30');

    publish(RedemptionCancelled, {
      redemptionId,
      customerId,
      cancelledAt: clock.now().toISOString(),
    });

    await reachesBalance(customerId, '100');
    await expect(entries(customerId)).resolves.toEqual([
      { type: 'CREDIT', points: '100', balance_after: '100' },
      { type: 'DEBIT', points: '-70', balance_after: '30' },
      { type: 'REVERSAL', points: '70', balance_after: '100' },
    ]);
  });

  it('FR-WA07: a cancellation without a debit ends in the DLQ instead of being acked silently', async () => {
    const redemptionId = randomUUID();

    publish(RedemptionCancelled, {
      redemptionId,
      customerId: randomUUID(),
      cancelledAt: clock.now().toISOString(),
    });

    const dead = await eventually(() => deadLetter(REDEMPTIONS_QUEUE), {
      timeoutMs: 30_000,
      intervalMs: 250,
    });
    expect(JSON.parse(dead.content.toString())).toMatchObject({ payload: { redemptionId } });
    expect(String(dead.properties.headers?.['x-dead-letter-reason'])).toContain(
      `No debit of redemption ${redemptionId}`,
    );
  });
});
