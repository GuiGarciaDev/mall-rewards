import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { remoteJwks } from '@mall/auth';
import { configureHttpApp, CORRELATION_ID_HEADER } from '@mall/http';
import { type IdGenerator, RandomIdGenerator, SystemClock } from '@mall/kernel';
import { createLogger, NestPinoLogger } from '@mall/logger';
import express from 'express';
import helmet from 'helmet';
import { Redis } from 'ioredis';
import type { GatewayConfig } from './config';
import { type GatewayInfrastructure, GatewayModule } from './gateway.module';
import { mapGatewayError } from './http/error-mapper';
import { RATE_LIMIT_REDIS_OPTIONS } from './redis/redis-rate-limit.counter';
import { NodeHttpUpstreamClient } from './upstream/node-http-upstream.client';

export const MAX_BODY_BYTES = 1024 * 1024;

export type InfrastructureOverrides = Partial<Omit<GatewayInfrastructure, 'config'>> & {
  ids?: IdGenerator;
};

export async function createGatewayApp(
  config: GatewayConfig,
  overrides: InfrastructureOverrides = {},
): Promise<NestExpressApplication> {
  const ids = overrides.ids ?? new RandomIdGenerator();
  const logger = overrides.logger ?? createLogger({ service: 'gateway', level: config.logLevel });
  const infrastructure: GatewayInfrastructure = {
    config,
    logger,
    clock: overrides.clock ?? new SystemClock(),
    redis: overrides.redis ?? new Redis(config.redisUrl, RATE_LIMIT_REDIS_OPTIONS),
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
