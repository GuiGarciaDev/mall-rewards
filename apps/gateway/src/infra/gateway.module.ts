import {
  type DynamicModule,
  Inject,
  Injectable,
  Module,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { JwtVerifier, type JwtVerifierOptions } from '@mall/auth';
import { HealthModule } from '@mall/http';
import type { Clock } from '@mall/kernel';
import type { Logger } from '@mall/logger';
import type { Redis } from 'ioredis';
import { ForwardRequest } from '../application/forward-request';
import { ResilientRateLimitCounter } from '../application/resilient-rate-limit-counter';
import { CircuitBreaker } from '../domain/circuit-breaker';
import type { GatewayConfig } from './config';
import { ProxyController } from './http/proxy.controller';
import { InMemoryRateLimitCounter } from './memory/in-memory-rate-limit.counter';
import { TrustedProxies } from './http/trusted-proxies';
import { RedisRateLimitCounter } from './redis/redis-rate-limit.counter';
import { NodeHttpUpstreamClient } from './upstream/node-http-upstream.client';

export interface GatewayInfrastructure {
  config: GatewayConfig;
  logger: Logger;
  clock: Clock;
  redis: Redis;
  accessTokenKeys: JwtVerifierOptions['keys'];
  upstreamClient: NodeHttpUpstreamClient;
}

const INFRASTRUCTURE = Symbol('INFRASTRUCTURE');

@Injectable()
class ConnectionCloser implements OnApplicationShutdown {
  constructor(@Inject(INFRASTRUCTURE) private readonly infrastructure: GatewayInfrastructure) {}

  onApplicationShutdown(): void {
    this.infrastructure.upstreamClient.close();
    this.infrastructure.redis.disconnect();
  }
}

@Module({})
export class GatewayModule {
  static register(infrastructure: GatewayInfrastructure): DynamicModule {
    const { config, logger, clock, redis, accessTokenKeys, upstreamClient } = infrastructure;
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
            ],
          }),
        }),
      ],
      controllers: [ProxyController],
      providers: [
        { provide: INFRASTRUCTURE, useValue: infrastructure },
        ConnectionCloser,
        { provide: TrustedProxies, useValue: new TrustedProxies(config.trustedProxies) },
        {
          provide: ForwardRequest,
          useValue: new ForwardRequest(
            config.forwarding,
            verifier,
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
