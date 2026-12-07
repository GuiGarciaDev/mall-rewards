import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { remoteJwks } from '@mall/auth';
import { configureHttpApp, setupOpenApi } from '@mall/http';
import { type Clock, type IdGenerator, RandomIdGenerator, SystemClock } from '@mall/kernel';
import { createLogger, type Logger, NestPinoLogger } from '@mall/logger';
import { Metrics, useMetrics } from '@mall/observability';
import {
  AmqpConnection,
  ConfirmPublisher,
  declareTopology,
  EventOutboxWriter,
  MessagingRuntime,
  OutboxRelay,
  PostgresInbox,
  PostgresOutbox,
  transactionRunnerOf,
} from '@mall/messaging';
import { Redis } from 'ioredis';
import type { JWTVerifyGetKey } from 'jose';
import {
  CreditPurchase,
  DebitRedemption,
  OpenWallet,
  ReverseRedemption,
} from '../application/ledger-operations';
import type { Ledger } from '../application/ports';
import type { WalletConfig } from './config';
import { mapWalletError } from './http/error-mapper';
import { purchasesConsumer, redemptionsConsumer, usersConsumer } from './messaging/consumers';
import { WALLET_TOPOLOGY } from './messaging/topology';
import { createPrismaClient } from './prisma/create-prisma-client';
import type { PrismaClient } from './prisma/generated/client';
import { PrismaEarningRuleRepository } from './prisma/prisma-earning-rules';
import { PrismaLedger } from './prisma/prisma-ledger';
import { RedisBalanceCache } from './redis/redis-balance-cache';
import { WalletModule } from './wallet.module';

export interface InfrastructureOverrides {
  metrics?: Metrics;
  logger?: Logger;
  clock?: Clock;
  ids?: IdGenerator;
  prisma?: PrismaClient;
  redis?: Redis;
  accessTokenKeys?: JWTVerifyGetKey;
  /** Wraps the ledger every use case gets, to inject a failure where a test needs one. */
  decorateLedger?: (ledger: Ledger) => Ledger;
}

const RELAY_BATCH_SIZE = 100;

/** The HTTP API, the consumers and the outbox relay run in one process. */
export async function createWalletApp(
  config: WalletConfig,
  overrides: InfrastructureOverrides = {},
): Promise<INestApplication> {
  const ids = overrides.ids ?? new RandomIdGenerator();
  const logger = overrides.logger ?? createLogger({ service: 'wallet', level: config.logLevel });
  const metrics = overrides.metrics ?? new Metrics('wallet');
  const clock = overrides.clock ?? new SystemClock();
  const prisma = overrides.prisma ?? createPrismaClient(config.databaseUrl);
  // Commands fail at once while Redis is away instead of queueing: a miss reads the database.
  const redis =
    overrides.redis ??
    new Redis(config.redisUrl, { enableOfflineQueue: false, maxRetriesPerRequest: 1 });
  const events = new EventOutboxWriter(new PostgresOutbox(clock), ids, clock);
  const prismaLedger = new PrismaLedger(prisma, events, clock);
  const ledger = overrides.decorateLedger?.(prismaLedger) ?? prismaLedger;
  const rules = new PrismaEarningRuleRepository(prisma);
  const cache = new RedisBalanceCache(redis, config.balanceCacheTtlMs, logger);

  const connection = new AmqpConnection({ url: config.rabbitmqUrl }, logger);
  connection.onConnect((model) => declareTopology(model, WALLET_TOPOLOGY));
  const publisher = new ConfirmPublisher(connection);
  const dependencies = {
    connection,
    publisher,
    processed: new PostgresInbox(prisma, clock),
    logger,
    settings: { retryWindowMs: config.retryWindowMs },
  };
  const messaging = new MessagingRuntime(
    connection,
    [
      new OutboxRelay(transactionRunnerOf(prisma), publisher, clock, logger, {
        intervalMs: config.outboxRelayIntervalMs,
        batchSize: RELAY_BATCH_SIZE,
      }),
    ],
    [
      usersConsumer(dependencies, new OpenWallet(ledger, clock)),
      purchasesConsumer(dependencies, new CreditPurchase(ledger, rules, cache, ids, clock)),
      redemptionsConsumer(
        dependencies,
        new DebitRedemption(ledger, cache, ids, clock),
        new ReverseRedemption(ledger, cache, ids, clock),
      ),
    ],
  );

  const app = await NestFactory.create(
    WalletModule.register({
      config,
      logger,
      clock,
      ids,
      prisma,
      redis,
      accessTokenKeys: overrides.accessTokenKeys ?? remoteJwks(config.jwt.jwksUrl),
      ledger,
      rules,
      cache,
      messaging,
    }),
    { logger: new NestPinoLogger(logger) },
  );
  useMetrics(app, metrics);
  configureHttpApp(app, { logger, idGenerator: ids, errorMapper: mapWalletError });
  setupOpenApi(app, {
    title: 'Mall Rewards — Wallet',
    description: 'Points ledger, earning rules, balance and statement.',
    version: '1.0.0',
  });
  return app;
}
