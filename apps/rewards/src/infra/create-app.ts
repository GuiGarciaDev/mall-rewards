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
  MongoInbox,
  MongoOutbox,
  MongoOutboxRelay,
} from '@mall/messaging';
import { Redis } from 'ioredis';
import type { JWTVerifyGetKey } from 'jose';
import type { RedemptionLock, Transactions, VoucherCodeGenerator } from '../application/ports';
import { ConfirmDebit, ExpireOverdueRedemptions, RejectDebit } from '../application/redemptions';
import { SyncStore } from '../application/stores';
import type { RewardsConfig } from './config';
import { CryptoVoucherCodes } from './crypto-voucher-codes';
import { mapRewardsError } from './http/error-mapper';
import { debitsConsumer, storesConsumer } from './messaging/consumers';
import { REWARDS_TOPOLOGY } from './messaging/topology';
import { connectMongo } from './mongo/connect';
import type { RewardsModels } from './mongo/models';
import {
  MongoCatalog,
  MongoRedemptions,
  MongoStoreDirectory,
  MongoTransactions,
  MongoVouchers,
} from './mongo/mongo-repositories';
import { RedemptionTimeoutJob } from './redemption-timeout-job';
import { RedisRedemptionLock } from './redis/redis-redemption-lock';
import { redemptionOutcomes } from './redemption-metrics';
import { RewardsModule } from './rewards.module';

export interface InfrastructureOverrides {
  metrics?: Metrics;
  logger?: Logger;
  clock?: Clock;
  ids?: IdGenerator;
  models?: RewardsModels;
  redis?: Redis;
  accessTokenKeys?: JWTVerifyGetKey;
  codes?: VoucherCodeGenerator;
  /** Wraps the transactions every use case gets, to inject a failure where a test needs one. */
  decorateTransactions?: (transactions: Transactions) => Transactions;
  decorateLock?: (lock: RedemptionLock) => RedemptionLock;
}

const RELAY_BATCH_SIZE = 100;
const RELAY_LEASE_MS = 30_000;
const SWEEP_BATCH_SIZE = 100;
const LOCK_RETRY_MS = 25;

/** The HTTP API, the consumers, the outbox relay and the timeout job run in one process. */
export async function createRewardsApp(
  config: RewardsConfig,
  overrides: InfrastructureOverrides = {},
): Promise<INestApplication> {
  const ids = overrides.ids ?? new RandomIdGenerator();
  const logger = overrides.logger ?? createLogger({ service: 'rewards', level: config.logLevel });
  const metrics = overrides.metrics ?? new Metrics('rewards');
  const clock = overrides.clock ?? new SystemClock();
  const models = overrides.models ?? (await connectMongo(config.mongoUrl));
  const db = models.connection.db;
  if (db === undefined) {
    throw new Error('the connection to MongoDB is not open');
  }
  // Commands fail at once while Redis is away instead of queueing: the lock is then skipped.
  const redis =
    overrides.redis ??
    new Redis(config.redisUrl, { enableOfflineQueue: false, maxRetriesPerRequest: 1 });
  const inbox = new MongoInbox(db, clock);
  const events = new EventOutboxWriter(new MongoOutbox(db, clock), ids, clock);
  const mongoTransactions = new MongoTransactions(models, events, inbox);
  const transactions = overrides.decorateTransactions?.(mongoTransactions) ?? mongoTransactions;
  const redisLock = new RedisRedemptionLock(redis, ids, logger, {
    ttlMs: config.redemption.lockTtlMs,
    waitMs: config.redemption.lockWaitMs,
    retryMs: LOCK_RETRY_MS,
  });
  const lock = overrides.decorateLock?.(redisLock) ?? redisLock;
  const catalog = new MongoCatalog(models);
  const stores = new MongoStoreDirectory(models);
  const redemptions = new MongoRedemptions(models);
  const codes = overrides.codes ?? new CryptoVoucherCodes();
  const outcomes = redemptionOutcomes(metrics);

  const connection = new AmqpConnection({ url: config.rabbitmqUrl }, logger);
  connection.onConnect((model) => declareTopology(model, REWARDS_TOPOLOGY));
  const publisher = new ConfirmPublisher(connection);
  const dependencies = {
    connection,
    publisher,
    processed: inbox,
    logger,
    settings: { retryWindowMs: config.retryWindowMs },
  };
  const messaging = new MessagingRuntime(
    connection,
    [
      new MongoOutboxRelay(db, publisher, clock, ids, logger, {
        intervalMs: config.outboxRelayIntervalMs,
        batchSize: RELAY_BATCH_SIZE,
        leaseMs: RELAY_LEASE_MS,
      }),
      new RedemptionTimeoutJob(
        new ExpireOverdueRedemptions(redemptions, transactions, clock),
        logger,
        { intervalMs: config.redemption.sweepIntervalMs, batchSize: SWEEP_BATCH_SIZE },
        outcomes,
      ),
    ],
    [
      storesConsumer(dependencies, new SyncStore(stores)),
      debitsConsumer(
        dependencies,
        new ConfirmDebit(transactions, codes, ids, clock),
        new RejectDebit(transactions, clock),
        outcomes,
      ),
    ],
  );

  const app = await NestFactory.create(
    RewardsModule.register({
      config,
      logger,
      clock,
      ids,
      models,
      redis,
      accessTokenKeys: overrides.accessTokenKeys ?? remoteJwks(config.jwt.jwksUrl),
      catalog,
      stores,
      redemptions,
      vouchers: new MongoVouchers(models),
      transactions,
      lock,
      messaging,
    }),
    { logger: new NestPinoLogger(logger) },
  );
  useMetrics(app, metrics);
  configureHttpApp(app, { logger, idGenerator: ids, errorMapper: mapRewardsError });
  setupOpenApi(app, {
    title: 'Mall Rewards — Rewards',
    description: 'Catalog, redemptions and vouchers.',
    version: '1.0.0',
  });
  return app;
}
