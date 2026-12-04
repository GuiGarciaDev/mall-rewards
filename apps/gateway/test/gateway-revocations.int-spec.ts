import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  AllSessionsRevoked,
  createEnvelope,
  EVENTS_EXCHANGE,
  type MessageContract,
  type PayloadOf,
  SessionRevoked,
} from '@mall/contracts';
import { deadLetterQueueOf } from '@mall/messaging';
import { eventually, startRabbitMq, startRedis } from '@mall/testing';
import type { StartedRabbitMQContainer } from '@testcontainers/rabbitmq';
import type { StartedRedisContainer } from '@testcontainers/redis';
import amqp, { type Channel, type ChannelModel } from 'amqplib';
import type { Redis } from 'ioredis';
import { randomUUID } from 'node:crypto';
import { REVOCATIONS_QUEUE } from '../src/infra/messaging/revocation-consumer';
import {
  connectGatewayRedis,
  connectRedis,
  createTokenFactory,
  startGateway,
  TestUpstream,
  testConfig,
  type TokenFactory,
} from './support';

const SECOND_MS = 1_000;

describe('gateway session revocations through the broker (NFR-GW08)', () => {
  let redisContainer: StartedRedisContainer;
  let rabbit: StartedRabbitMQContainer;
  let redis: Redis;
  let broker: ChannelModel;
  let channel: Channel;
  let identity: TestUpstream;
  let tokens: TokenFactory;
  let gateway: { app: NestExpressApplication; url: string };

  const me = (token: string) =>
    fetch(`${gateway.url}/api/auth/me`, { headers: { authorization: `Bearer ${token}` } });

  function publish<C extends MessageContract>(contract: C, payload: PayloadOf<C>): void {
    const envelope = createEnvelope(contract, payload, {
      eventId: randomUUID(),
      occurredAt: new Date(),
      correlationId: 'revocation-test',
    });
    channel.publish(EVENTS_EXCHANGE, contract.type, Buffer.from(JSON.stringify(envelope)), {
      messageId: envelope.eventId,
      type: contract.type,
      contentType: 'application/json',
    });
  }

  async function statusOf(token: string): Promise<number> {
    return (await me(token)).status;
  }

  beforeAll(async () => {
    [redisContainer, rabbit] = await Promise.all([startRedis(), startRabbitMq()]);
    redis = await connectRedis(redisContainer.getConnectionUrl());
    broker = await amqp.connect(rabbit.getAmqpUrl());
    channel = await broker.createChannel();
    tokens = await createTokenFactory();
    identity = await TestUpstream.start();
    identity.jwks = tokens.jwks;
    gateway = await startGateway(
      testConfig({
        GATEWAY_REDIS_URL: redisContainer.getConnectionUrl(),
        GATEWAY_RABBITMQ_URL: rabbit.getAmqpUrl(),
        IDENTITY_URL: identity.url,
        PURCHASES_URL: identity.url,
      }),
      { redis: await connectGatewayRedis(redisContainer.getConnectionUrl()) },
    );
    // The consumer's queue exists once the gateway has connected and declared its topology.
    // A failed check closes its channel, so each attempt opens one of its own.
    await eventually(
      async () => {
        const probe = await broker.createChannel();
        await probe.checkQueue(REVOCATIONS_QUEUE);
        await probe.close();
      },
      { timeoutMs: 30_000 },
    );
  });

  beforeEach(async () => {
    await redis.flushall();
    identity.reset();
  });

  afterAll(async () => {
    await gateway.app.close();
    await identity.stop();
    await broker.close();
    redis.disconnect();
    await Promise.all([redisContainer.stop(), rabbit.stop()]);
  });

  it('NFR-GW08: a token of a revoked session is refused within 5 s, other sessions keep working', async () => {
    const userId = randomUUID();
    const sessionId = randomUUID();
    const revoked = await tokens.sign(userId, { sessionId });
    const other = await tokens.sign(userId, { sessionId: randomUUID() });
    expect(await statusOf(revoked)).toBe(200);

    publish(SessionRevoked, {
      userId,
      sessionId,
      reason: 'LOGOUT',
      revokedAt: new Date().toISOString(),
    });

    await eventually(
      async () => {
        expect(await statusOf(revoked)).toBe(401);
      },
      { timeoutMs: 5_000 },
    );
    const refused = await me(revoked);
    expect(await refused.json()).toMatchObject({
      status: 401,
      detail: 'The access token was revoked.',
    });
    expect(await statusOf(other)).toBe(200);
  });

  it('NFR-GW08: logout from all sessions refuses the tokens issued before it and accepts those issued after', async () => {
    const userId = randomUUID();
    const revokedAt = new Date();
    const before = await tokens.sign(userId, {
      issuedAt: new Date(revokedAt.getTime() - 2 * SECOND_MS),
    });
    const after = await tokens.sign(userId, {
      issuedAt: new Date(revokedAt.getTime() + SECOND_MS),
    });
    const anotherUser = await tokens.sign(randomUUID(), {
      issuedAt: new Date(revokedAt.getTime() - 2 * SECOND_MS),
    });

    publish(AllSessionsRevoked, { userId, revokedAt: revokedAt.toISOString() });

    await eventually(
      async () => {
        expect(await statusOf(before)).toBe(401);
      },
      { timeoutMs: 5_000 },
    );
    expect(await statusOf(after)).toBe(200);
    expect(await statusOf(anotherUser)).toBe(200);
  });

  it('NFR-GW08: repeated and out-of-order revocations keep the latest one and nothing reaches the DLQ', async () => {
    const userId = randomUUID();
    const now = Date.now();
    const latest = new Date(now - 10 * SECOND_MS);
    const older = new Date(now - 60 * SECOND_MS);
    const between = await tokens.sign(userId, { issuedAt: new Date(now - 30 * SECOND_MS) });
    const afterLatest = await tokens.sign(userId, { issuedAt: new Date(now - 5 * SECOND_MS) });

    publish(AllSessionsRevoked, { userId, revokedAt: latest.toISOString() });
    publish(AllSessionsRevoked, { userId, revokedAt: latest.toISOString() });
    publish(AllSessionsRevoked, { userId, revokedAt: older.toISOString() });

    await eventually(
      async () => {
        expect(await statusOf(between)).toBe(401);
        expect((await channel.checkQueue(REVOCATIONS_QUEUE)).messageCount).toBe(0);
      },
      { timeoutMs: 5_000 },
    );
    expect(await statusOf(afterLatest)).toBe(200);
    expect(await redis.get(`gateway:revoked-before:${userId}`)).toBe(String(latest.getTime()));
    expect((await channel.checkQueue(deadLetterQueueOf(REVOCATIONS_QUEUE))).messageCount).toBe(0);
  });
});
