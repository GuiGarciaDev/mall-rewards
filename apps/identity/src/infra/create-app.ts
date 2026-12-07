import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { configureHttpApp, setupOpenApi } from '@mall/http';
import { RandomIdGenerator, SystemClock } from '@mall/kernel';
import { EVENTS_EXCHANGE } from '@mall/contracts';
import { createLogger, type Logger, NestPinoLogger } from '@mall/logger';
import { Metrics, useMetrics } from '@mall/observability';
import {
  AmqpConnection,
  ConfirmPublisher,
  declareTopology,
  EventOutboxWriter,
  MessagingRuntime,
  OutboxRelay,
  PostgresOutbox,
  transactionRunnerOf,
} from '@mall/messaging';
import type { Clock } from '@mall/kernel';
import { Redis } from 'ioredis';
import type { IdentityConfig } from './config';
import { Argon2PasswordHasher } from './crypto/crypto-adapters';
import { mapIdentityError } from './http/error-mapper';
import { type IdentityInfrastructure, IdentityModule } from './identity.module';
import { retentionMs, SigningKeySet } from './jwt/key-set';
import { signingKeyFromPem } from './jwt/signing-key';
import { createPrismaClient } from './prisma/create-prisma-client';
import type { PrismaClient } from './prisma/generated/client';

export type InfrastructureOverrides = Partial<
  Omit<IdentityInfrastructure, 'config' | 'messaging' | 'events'>
> & { metrics?: Metrics };

export async function createIdentityApp(
  config: IdentityConfig,
  overrides: InfrastructureOverrides = {},
): Promise<INestApplication> {
  const ids = overrides.ids ?? new RandomIdGenerator();
  const logger = overrides.logger ?? createLogger({ service: 'identity', level: config.logLevel });
  const clock = overrides.clock ?? new SystemClock();
  const prisma = overrides.prisma ?? createPrismaClient(config.databaseUrl);
  const infrastructure: IdentityInfrastructure = {
    config,
    logger,
    ids,
    clock,
    prisma,
    messaging: messagingOf(config, prisma, clock, logger),
    events: new EventOutboxWriter(new PostgresOutbox(clock), ids, clock),
    redis: overrides.redis ?? new Redis(config.redisUrl, { lazyConnect: false }),
    signingKeys: overrides.signingKeys ?? (await signingKeysOf(config)),
    passwordHasher: overrides.passwordHasher ?? new Argon2PasswordHasher(),
  };

  const app = await NestFactory.create(IdentityModule.register(infrastructure), {
    logger: new NestPinoLogger(logger),
  });
  useMetrics(app, overrides.metrics ?? new Metrics('identity'));
  configureHttpApp(app, { logger, idGenerator: ids, errorMapper: mapIdentityError });
  setupOpenApi(app, {
    title: 'Mall Rewards — Identity',
    description: 'Customer registration, authentication, sessions and public keys.',
    version: '1.0.0',
  });
  return app;
}

async function signingKeysOf(config: IdentityConfig): Promise<SigningKeySet> {
  const { privateKeyPem, nextPrivateKeyPem, retiredKeys, accessTokenTtlSeconds } = config.jwt;
  return new SigningKeySet(
    await signingKeyFromPem(privateKeyPem),
    nextPrivateKeyPem === null ? null : await signingKeyFromPem(nextPrivateKeyPem),
    retiredKeys,
    retentionMs(accessTokenTtlSeconds),
  );
}

const RELAY_BATCH_SIZE = 100;

/** Identity only publishes: its outbox relay, on a connection that declares the events exchange. */
function messagingOf(
  config: IdentityConfig,
  prisma: PrismaClient,
  clock: Clock,
  logger: Logger,
): MessagingRuntime {
  const connection = new AmqpConnection({ url: config.rabbitmqUrl }, logger);
  connection.onConnect((model) =>
    declareTopology(model, { exchanges: [{ name: EVENTS_EXCHANGE, type: 'topic' }] }),
  );
  const relay = new OutboxRelay(
    transactionRunnerOf(prisma),
    new ConfirmPublisher(connection),
    clock,
    logger,
    { intervalMs: config.outboxRelayIntervalMs, batchSize: RELAY_BATCH_SIZE },
  );
  return new MessagingRuntime(connection, [relay]);
}
