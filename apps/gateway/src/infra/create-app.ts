import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { remoteJwks } from '@mall/auth';
import { configureHttpApp, CORRELATION_ID_HEADER, setupOpenApi } from '@mall/http';
import { type IdGenerator, RandomIdGenerator, SystemClock } from '@mall/kernel';
import { createLogger, type Logger, NestPinoLogger } from '@mall/logger';
import {
  AmqpConnection,
  ConfirmPublisher,
  declareTopology,
  MessagingRuntime,
} from '@mall/messaging';
import { Metrics, useMetrics } from '@mall/observability';
import { AggregateDocs } from '../application/aggregate-docs';
import { RecordRevocation } from '../application/record-revocation';
import { UpstreamCalls } from '../application/upstream-calls';
import type { ApiDocument } from '../domain/api-docs';
import { SERVICE_NAMES } from '../domain/routes';
import express from 'express';
import helmet from 'helmet';
import { Redis } from 'ioredis';
import type { GatewayConfig } from './config';
import { type GatewayInfrastructure, GatewayModule } from './gateway.module';
import { mapGatewayError } from './http/error-mapper';
import { RATE_LIMIT_REDIS_OPTIONS } from './redis/redis-rate-limit.counter';
import { MeasuredUpstreamClient } from './upstream/measured-upstream.client';
import { NodeHttpUpstreamClient } from './upstream/node-http-upstream.client';
import { ProxyOverhead } from './http/proxy-overhead';
import { REVOCATIONS_TOPOLOGY, revocationConsumer } from './messaging/revocation-consumer';
import { RedisRevocationStore } from './redis/redis-revocation.store';

export const MAX_BODY_BYTES = 1024 * 1024;

export type InfrastructureOverrides = Partial<
  Omit<GatewayInfrastructure, 'config' | 'revocations' | 'messaging' | 'calls' | 'overhead'>
> & {
  ids?: IdGenerator;
  metrics?: Metrics;
};

const DOCS_TIMEOUT_MS = 3_000;
const DOCS_CACHE_MS = 60_000;
const CIRCUIT_STATES = ['closed', 'open', 'half-open'] as const;

export async function createGatewayApp(
  config: GatewayConfig,
  overrides: InfrastructureOverrides = {},
): Promise<NestExpressApplication> {
  const ids = overrides.ids ?? new RandomIdGenerator();
  const logger = overrides.logger ?? createLogger({ service: 'gateway', level: config.logLevel });
  const clock = overrides.clock ?? new SystemClock();
  const redis = overrides.redis ?? new Redis(config.redisUrl, RATE_LIMIT_REDIS_OPTIONS);
  const revocations = new RedisRevocationStore(redis);
  const metrics = overrides.metrics ?? new Metrics('gateway');
  const upstreamClient = overrides.upstreamClient ?? new NodeHttpUpstreamClient();
  const calls = new UpstreamCalls(
    config.forwarding,
    new MeasuredUpstreamClient(upstreamClient, metrics),
    clock,
  );
  metrics.gauge({
    name: 'gateway_circuit_state',
    help: 'The circuit breaker state of each service: 1 for the current state, 0 for the others.',
    labelNames: ['upstream', 'state'],
    collect() {
      for (const [upstream, current] of calls.circuitStates()) {
        for (const state of CIRCUIT_STATES) {
          this.set({ upstream, state }, state === current ? 1 : 0);
        }
      }
    },
  });
  const overhead = new ProxyOverhead(metrics);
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
    upstreamClient,
    calls,
    overhead,
  };

  // The body is forwarded as raw bytes, so Nest must not parse it.
  const app = await NestFactory.create<NestExpressApplication>(
    GatewayModule.register(infrastructure),
    { logger: new NestPinoLogger(logger), bodyParser: false },
  );
  app.use(overhead.arrival());
  useMetrics(app, metrics);
  configureHttpApp(app, { logger, idGenerator: ids, errorMapper: mapGatewayError });
  app.use(helmet());
  app.enableCors({
    origin: config.corsOrigins,
    exposedHeaders: [CORRELATION_ID_HEADER, 'Retry-After'],
    maxAge: 600,
  });
  app.use(express.raw({ type: () => true, limit: MAX_BODY_BYTES }));
  const docs = new AggregateDocs(
    calls,
    {
      services: SERVICE_NAMES.filter(
        (service) => config.forwarding.upstreams[service] !== undefined,
      ),
      timeoutMs: DOCS_TIMEOUT_MS,
      cacheMs: DOCS_CACHE_MS,
    },
    clock,
    logger,
  );
  setupOpenApi(app, {
    title: 'Mall Rewards — API',
    description:
      'Every service as a client reaches it through the gateway, and the customer home (BFF).',
    version: '1.0.0',
    patchDocument: async (document) =>
      (await docs.execute(document as unknown as ApiDocument)) as unknown as typeof document,
  });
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
