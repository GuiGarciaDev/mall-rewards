import type { INestApplication } from '@nestjs/common';
import {
  AllSessionsRevoked,
  contractOf,
  type Envelope,
  EVENTS_EXCHANGE,
  SessionRevoked,
  UserRegistered,
} from '@mall/contracts';
import { createLogger } from '@mall/logger';
import { eventually, startRabbitMq } from '@mall/testing';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { StartedRabbitMQContainer } from '@testcontainers/rabbitmq';
import type { StartedRedisContainer } from '@testcontainers/redis';
import amqp, { type Channel, type ChannelModel } from 'amqplib';
import type { Redis } from 'ioredis';
import { decodeJwt } from 'jose';
import request from 'supertest';
import type { PrismaClient } from '../src/infra/prisma/generated/client';
import {
  queryRows,
  startApp,
  startDatabase,
  startRedisClient,
  testConfig,
  truncateUsers,
} from './support';

const PASSWORD = 'correct-horse-1';
const customer = {
  name: 'Ana Silva',
  email: 'ana@example.com',
  cpf: '529.982.247-25',
  password: PASSWORD,
};
const QUEUE = 'test.identity-events';

describe('identity events through the broker', () => {
  let database: { container: StartedPostgreSqlContainer; url: string; prisma: PrismaClient };
  let cache: { container: StartedRedisContainer; url: string; redis: Redis };
  let rabbit: StartedRabbitMQContainer;
  let broker: ChannelModel;
  let channel: Channel;
  let app: INestApplication;
  let received: Envelope[];

  const http = () => request(app.getHttpServer());
  const login = () =>
    http().post('/auth/login').send({ email: customer.email, password: PASSWORD });
  const sidOf = (accessToken: string) => decodeJwt(accessToken)['sid'];

  /** Every event published so far, each validated against its contract (NFR-G03). */
  async function collect(): Promise<Envelope[]> {
    for (;;) {
      const message = await channel.get(QUEUE, { noAck: true });
      if (message === false) {
        return received;
      }
      const body: unknown = JSON.parse(message.content.toString());
      const type = (body as { eventType: string }).eventType;
      received.push(contractOf(type)?.envelope.parse(body) ?? (body as Envelope));
    }
  }

  async function eventsOfType(type: string, count: number): Promise<Envelope[]> {
    return eventually(async () => {
      const matching = (await collect()).filter((event) => event.eventType === type);
      expect(matching).toHaveLength(count);
      return matching;
    });
  }

  beforeAll(async () => {
    [database, cache, rabbit] = await Promise.all([
      startDatabase(),
      startRedisClient(),
      startRabbitMq(),
    ]);
    broker = await amqp.connect(rabbit.getAmqpUrl());
    channel = await broker.createChannel();
    await channel.assertExchange(EVENTS_EXCHANGE, 'topic', { durable: true });
    await channel.assertQueue(QUEUE);
    await channel.bindQueue(QUEUE, EVENTS_EXCHANGE, '#');
  });

  afterAll(async () => {
    await broker.close();
    await database.prisma.$disconnect();
    cache.redis.disconnect();
    await Promise.all([database.container.stop(), cache.container.stop(), rabbit.stop()]);
  });

  beforeEach(async () => {
    await truncateUsers(database.url);
    await cache.redis.flushdb();
    await channel.purgeQueue(QUEUE);
    received = [];
    app = await startApp(testConfig(database.url, cache.url, rabbit.getAmqpUrl()), {
      logger: createLogger({ service: 'identity', level: 'silent' }),
    });
  });

  afterEach(async () => {
    await app.close();
  });

  it('FR-ID12 NFR-G09: a registration reaches the broker as UserRegistered, with the correlation id of the request', async () => {
    const response = await http()
      .post('/auth/register')
      .set('X-Correlation-Id', 'register-ana')
      .send(customer);

    const [event] = await eventsOfType('UserRegistered', 1);
    expect(event).toEqual({
      eventId: expect.stringMatching(/^[0-9a-f-]{36}$/) as unknown,
      eventType: 'UserRegistered',
      eventVersion: 1,
      occurredAt: expect.stringMatching(/Z$/) as unknown,
      correlationId: 'register-ana',
      payload: {
        userId: response.body.id,
        role: 'CUSTOMER',
        cpf: '52998224725',
        registeredAt: expect.stringMatching(/Z$/) as unknown,
      },
    });
    expect(UserRegistered.envelope.safeParse(event).success).toBe(true);
    await eventually(async () => {
      await expect(
        queryRows(database.url, 'SELECT id FROM outbox_messages WHERE published_at IS NULL'),
      ).resolves.toEqual([]);
    });
  });

  it('FR-ID15: logout publishes SessionRevoked carrying the sid of the access token', async () => {
    await http().post('/auth/register').send(customer);
    const { body: tokens } = await login();

    await http().post('/auth/logout').send({ refreshToken: tokens.refreshToken }).expect(204);

    const [event] = await eventsOfType('SessionRevoked', 1);
    expect(SessionRevoked.envelope.parse(event).payload).toMatchObject({
      userId: decodeJwt(tokens.accessToken).sub,
      sessionId: sidOf(tokens.accessToken),
      reason: 'LOGOUT',
    });
  });

  it('FR-ID15: reuse of a refresh token publishes SessionRevoked for its session', async () => {
    await http().post('/auth/register').send(customer);
    const { body: tokens } = await login();
    await http().post('/auth/refresh').send({ refreshToken: tokens.refreshToken }).expect(200);

    await http().post('/auth/refresh').send({ refreshToken: tokens.refreshToken }).expect(401);

    const [event] = await eventsOfType('SessionRevoked', 1);
    expect(event?.payload).toMatchObject({
      sessionId: sidOf(tokens.accessToken),
      reason: 'REFRESH_TOKEN_REUSE',
    });
  });

  it('FR-ID15: ending a session from the sessions API publishes SessionRevoked', async () => {
    await http().post('/auth/register').send(customer);
    const { body: first } = await login();
    const { body: second } = await login();

    await http()
      .delete(`/auth/sessions/${String(sidOf(second.accessToken))}`)
      .set('Authorization', `Bearer ${String(first.accessToken)}`)
      .expect(204);

    const [event] = await eventsOfType('SessionRevoked', 1);
    expect(event?.payload).toMatchObject({
      sessionId: sidOf(second.accessToken),
      reason: 'REVOKED_BY_USER',
    });
  });

  it('FR-ID15: logout from all sessions publishes every session and AllSessionsRevoked', async () => {
    await http().post('/auth/register').send(customer);
    const { body: first } = await login();
    const { body: second } = await login();

    await http()
      .post('/auth/logout-all')
      .set('Authorization', `Bearer ${String(first.accessToken)}`)
      .expect(204);

    const sessions = await eventsOfType('SessionRevoked', 2);
    const [all] = await eventsOfType('AllSessionsRevoked', 1);
    expect(
      new Set(sessions.map((event) => (event.payload as { sessionId: string }).sessionId)),
    ).toEqual(new Set([sidOf(first.accessToken), sidOf(second.accessToken)]));
    expect(AllSessionsRevoked.envelope.parse(all).payload).toEqual({
      userId: decodeJwt(first.accessToken).sub,
      revokedAt: expect.stringMatching(/Z$/) as unknown,
    });
  });

  it('NFR-G09: a registration whose event cannot be written creates no user', async () => {
    await queryRows(database.url, 'ALTER TABLE outbox_messages RENAME TO outbox_messages_away');
    try {
      const response = await http().post('/auth/register').send(customer);

      expect(response.status).toBe(500);
    } finally {
      await queryRows(database.url, 'ALTER TABLE outbox_messages_away RENAME TO outbox_messages');
    }
    await expect(queryRows(database.url, 'SELECT id FROM users')).resolves.toEqual([]);
  });

  it('NFR-G18: readiness reports the broker without depending on it', async () => {
    const response = await eventually(async () => {
      const ready = await http().get('/health/ready');
      expect(ready.body.checks.broker).toBe('up');
      return ready;
    });

    expect(response.status).toBe(200);
  });
});
