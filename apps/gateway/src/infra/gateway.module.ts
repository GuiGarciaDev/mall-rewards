import {
  type DynamicModule,
  Inject,
  Injectable,
  Module,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { JwtVerifier, type JwtVerifierOptions } from '@mall/auth';
import { HealthModule } from '@mall/http';
import { CircuitBreaker, type Clock } from '@mall/kernel';
import type { Logger } from '@mall/logger';
import type { MessagingRuntime } from '@mall/messaging';
import type { Redis } from 'ioredis';
import { ForwardRequest } from '../application/forward-request';
import { ResilientRateLimitCounter } from '../application/resilient-rate-limit-counter';
import type { GatewayConfig } from './config';
import { ProxyController } from './http/proxy.controller';
import { InMemoryRateLimitCounter } from './memory/in-memory-rate-limit.counter';
import { TrustedProxies } from './http/trusted-proxies';
import { RedisRateLimitCounter } from './redis/redis-rate-limit.counter';
import type { RedisRevocationStore } from './redis/redis-revocation.store';
import { NodeHttpUpstreamClient } from './upstream/node-http-upstream.client';

export interface GatewayInfrastructure {
  config: GatewayConfig;
  logger: Logger;
  clock: Clock;
  redis: Redis;
  accessTokenKeys: JwtVerifierOptions['keys'];
  upstreamClient: NodeHttpUpstreamClient;
  revocations: RedisRevocationStore;
  messaging: MessagingRuntime;
}

const INFRASTRUCTURE = Symbol('INFRASTRUCTURE');

@Injectable()
class Lifecycle implements OnApplicationBootstrap, OnApplicationShutdown {
  constructor(@Inject(INFRASTRUCTURE) private readonly infrastructure: GatewayInfrastructure) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.infrastructure.messaging.start();
  }

  // The consumer writes to Redis, so it finishes before Redis is disconnected.
  async onApplicationShutdown(): Promise<void> {
    await this.infrastructure.messaging.stop();
    this.infrastructure.upstreamClient.close();
    this.infrastructure.redis.disconnect();
  }
}

@Module({})
export class GatewayModule {
  static register(infrastructure: GatewayInfrastructure): DynamicModule {
    const { config, logger, clock, redis, accessTokenKeys, upstreamClient, messaging } =
      infrastructure;
    const verifier = new JwtVerifier({
      keys: accessTokenKeys,
      issuer: config.jwt.issuer,
      audience: config.jwt.audience,
      clock,
    });

    return {
      module: GatewayModule,
      imports: [
        HealthModule.register({
          useFactory: () => ({
            logger,
            indicators: [
              {
                name: 'redis',
                // Without Redis the rate limit counts in memory per instance (NFR-GW07).
                critical: false,
                check: async () => {
                  await redis.ping();
                },
              },
              {
                name: 'broker',
                // Without it revocations stop arriving; tokens still expire on their own.
                critical: false,
                check: () =>
                  messaging.connection.connected
                    ? Promise.resolve()
                    : Promise.reject(new Error('not connected to the broker')),
              },
            ],
          }),
        }),
      ],
      controllers: [ProxyController],
      providers: [
        { provide: INFRASTRUCTURE, useValue: infrastructure },
        Lifecycle,
        { provide: TrustedProxies, useValue: new TrustedProxies(config.trustedProxies) },
        {
          provide: ForwardRequest,
          useValue: new ForwardRequest(
            config.forwarding,
            verifier,
            infrastructure.revocations,
            new ResilientRateLimitCounter(
              new RedisRateLimitCounter(redis),
              new InMemoryRateLimitCounter(clock, config.rateLimitStore.fallback),
              new CircuitBreaker(config.rateLimitStore.circuitBreaker, clock),
              logger,
            ),
            upstreamClient,
            clock,
            logger,
          ),
        },
      ],
    };
  }
}
