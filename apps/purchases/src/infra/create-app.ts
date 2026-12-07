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
import type { JWTVerifyGetKey } from 'jose';
import { RecordCustomer } from '../application/operations';
import type { InvoiceValidatorPort } from '../application/ports';
import { ValidateSubmission } from '../application/validation';
import { ValidationPolicy } from '../domain/validation-policy';
import type { PurchasesConfig } from './config';
import { mapPurchasesError } from './http/error-mapper';
import { customersConsumer, validationConsumer } from './messaging/consumers';
import { RabbitValidationDeadLetters } from './messaging/rabbit-dead-letters';
import { PURCHASES_TOPOLOGY } from './messaging/topology';
import { validationOutcomes } from './validation-metrics';
import { createPrismaClient } from './prisma/create-prisma-client';
import type { PrismaClient } from './prisma/generated/client';
import { PrismaPurchaseRepository } from './prisma/prisma-purchase.repository';
import { PrismaCustomerDirectory, PrismaStoreRepository } from './prisma/prisma-stores';
import { PurchasesModule } from './purchases.module';
import { DEFAULT_SEFAZ_SETTINGS, HttpFakeSefazValidator } from './sefaz/http-fake-sefaz.validator';

export interface InfrastructureOverrides {
  metrics?: Metrics;
  logger?: Logger;
  clock?: Clock;
  ids?: IdGenerator;
  prisma?: PrismaClient;
  accessTokenKeys?: JWTVerifyGetKey;
  invoiceValidator?: InvoiceValidatorPort;
}

const RELAY_BATCH_SIZE = 100;

/** The HTTP API, the validation worker and the outbox relay run in one process. */
export async function createPurchasesApp(
  config: PurchasesConfig,
  overrides: InfrastructureOverrides = {},
): Promise<INestApplication> {
  const ids = overrides.ids ?? new RandomIdGenerator();
  const logger = overrides.logger ?? createLogger({ service: 'purchases', level: config.logLevel });
  const metrics = overrides.metrics ?? new Metrics('purchases');
  const clock = overrides.clock ?? new SystemClock();
  const prisma = overrides.prisma ?? createPrismaClient(config.databaseUrl);
  const events = new EventOutboxWriter(new PostgresOutbox(clock), ids, clock);
  const purchases = new PrismaPurchaseRepository(prisma, events, clock);
  const stores = new PrismaStoreRepository(prisma, events);

  const connection = new AmqpConnection({ url: config.rabbitmqUrl }, logger);
  connection.onConnect((model) => declareTopology(model, PURCHASES_TOPOLOGY));
  const publisher = new ConfirmPublisher(connection);
  const validate = new ValidateSubmission(
    purchases,
    stores,
    new PrismaCustomerDirectory(prisma, clock),
    overrides.invoiceValidator ??
      new HttpFakeSefazValidator({ ...DEFAULT_SEFAZ_SETTINGS, ...config.sefaz }, clock),
    new ValidationPolicy({ retryWindowMs: config.validation.retryWindowMs }),
    config.validation,
    clock,
  );
  const messaging = new MessagingRuntime(
    connection,
    [
      new OutboxRelay(transactionRunnerOf(prisma), publisher, clock, logger, {
        intervalMs: config.outboxRelayIntervalMs,
        batchSize: RELAY_BATCH_SIZE,
      }),
    ],
    [
      validationConsumer(
        connection,
        publisher,
        validate,
        new PostgresInbox(prisma, clock),
        config.validation,
        logger,
        validationOutcomes(metrics),
      ),
      customersConsumer(
        connection,
        publisher,
        new RecordCustomer(new PrismaCustomerDirectory(prisma, clock)),
        config.validation,
        logger,
      ),
    ],
  );

  const app = await NestFactory.create(
    PurchasesModule.register({
      config,
      logger,
      clock,
      ids,
      prisma,
      accessTokenKeys: overrides.accessTokenKeys ?? remoteJwks(config.jwt.jwksUrl),
      purchases,
      stores,
      deadLetters: new RabbitValidationDeadLetters(connection, publisher),
      messaging,
    }),
    { logger: new NestPinoLogger(logger) },
  );
  useMetrics(app, metrics);
  configureHttpApp(app, { logger, idGenerator: ids, errorMapper: mapPurchasesError });
  setupOpenApi(app, {
    title: 'Mall Rewards — Purchases',
    description: 'Stores, invoice submission, validation against SEFAZ and review.',
    version: '1.0.0',
  });
  return app;
}
