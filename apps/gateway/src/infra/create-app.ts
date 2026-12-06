import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { remoteJwks } from '@mall/auth';
import { configureHttpApp, CORRELATION_ID_HEADER } from '@mall/http';
import { type IdGenerator, RandomIdGenerator, SystemClock } from '@mall/kernel';
import { createLogger, type Logger, NestPinoLogger } from '@mall/logger';
import {
  AmqpConnection,
  ConfirmPublisher,
  declareTopology,
  MessagingRuntime,
} from '@mall/messaging';
import { RecordRevocation } from '../application/record-revocation';
import express from 'express';
import helmet from 'helmet';
import { Redis } from 'ioredis';
import type { GatewayConfig } from './config';
import { type GatewayInfrastructure, GatewayModule } from './gateway.module';
import { mapGatewayError } from './http/error-mapper';
import { RATE_LIMIT_REDIS_OPTIONS } from './redis/redis-rate-limit.counter';
import { NodeHttpUpstreamClient } from './upstream/node-http-upstream.client';
import { REVOCATIONS_TOPOLOGY, revocationConsumer } from './messaging/revocation-consumer';
import { RedisRevocationStore } from './redis/redis-revocation.store';

export const MAX_BODY_BYTES = 1024 * 1024;

export type InfrastructureOverrides = Partial<
  Omit<GatewayInfrastructure, 'config' | 'revocations' | 'messaging'>
> & {
  ids?: IdGenerator;
};

export async function createGatewayApp(
  config: GatewayConfig,
  overrides: InfrastructureOverrides = {},
): Promise<NestExpressApplication> {
  const ids = overrides.ids ?? new RandomIdGenerator();
  const logger = overrides.logger ?? createLogger({ service: 'gateway', level: config.logLevel });
  const clock = overrides.clock ?? new SystemClock();
  const redis = overrides.redis ?? new Redis(config.redisUrl, RATE_LIMIT_REDIS_OPTIONS);
  const revocations = new RedisRevocationStore(redis);
  const infrastructure: GatewayInfrastructure = {
    config,
    logger,
    clock,
    redis,
    revocations,
    messaging: messagingOf(
      config,
      new RecordRevocation(revocations, clock, config.jwt.accessTokenTtlMs),
      logger,
    ),
    accessTokenKeys: overrides.accessTokenKeys ?? remoteJwks(config.jwt.jwksUrl),
    upstreamClient: overrides.upstreamClient ?? new NodeHttpUpstreamClient(),
  };

  // The body is forwarded as raw bytes, so Nest must not parse it.
  const app = await NestFactory.create<NestExpressApplication>(
    GatewayModule.register(infrastructure),
    { logger: new NestPinoLogger(logger), bodyParser: false },
  );
  configureHttpApp(app, { logger, idGenerator: ids, errorMapper: mapGatewayError });
  app.use(helmet());
  app.enableCors({
    origin: config.corsOrigins,
    exposedHeaders: [CORRELATION_ID_HEADER, 'Retry-After'],
    maxAge: 600,
  });
  app.use(express.raw({ type: () => true, limit: MAX_BODY_BYTES }));
  return app;
}

/** The gateway consumes the session revocations into its denylist (NFR-GW08). */
function messagingOf(
  config: GatewayConfig,
  record: RecordRevocation,
  logger: Logger,
): MessagingRuntime {
  const connection = new AmqpConnection({ url: config.rabbitmqUrl }, logger);
  connection.onConnect((model) => declareTopology(model, REVOCATIONS_TOPOLOGY));
  const publisher = new ConfirmPublisher(connection);
  const consumer = revocationConsumer(
    connection,
    publisher,
    record,
    config.jwt.accessTokenTtlMs,
    logger,
  );
  return new MessagingRuntime(connection, [], [consumer]);
}
