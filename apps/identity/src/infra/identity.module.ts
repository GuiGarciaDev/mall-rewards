import {
  type DynamicModule,
  Inject,
  Injectable,
  Module,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { AuthModule, localJwks } from '@mall/auth';
import type { JSONWebKeySet, JWTVerifyGetKey } from 'jose';
import { HealthModule } from '@mall/http';
import type { Clock, IdGenerator } from '@mall/kernel';
import type { Logger } from '@mall/logger';
import type { Redis } from 'ioredis';
import type { PasswordHasher } from '../application/ports';
import { SessionTokens } from '../application/session-tokens';
import {
  GetMe,
  ListSessions,
  Login,
  Logout,
  LogoutAll,
  RefreshUserSession,
  RegisterCustomer,
  RevokeSession,
} from '../application/use-cases';
import type { IdentityConfig } from './config';
import { RandomSecretGenerator, Sha256TokenHasher } from './crypto/crypto-adapters';
import { AuthController, CLOCK, JWKS, JwksController, LOGGER } from './http/controllers';
import { JoseAccessTokenIssuer } from './jwt/jose-access-token-issuer';
import type { SigningKeySet } from './jwt/key-set';
import type { PrismaClient } from './prisma/generated/client';
import { PrismaUserRepository } from './prisma/prisma-user.repository';
import { RedisLoginAttemptStore } from './redis/redis-login-attempt.store';
import { RedisRefreshSessionStore } from './redis/redis-refresh-session.store';

export interface IdentityInfrastructure {
  config: IdentityConfig;
  logger: Logger;
  clock: Clock;
  ids: IdGenerator;
  prisma: PrismaClient;
  redis: Redis;
  signingKeys: SigningKeySet;
  passwordHasher: PasswordHasher;
}

const INFRASTRUCTURE = Symbol('INFRASTRUCTURE');

@Injectable()
class ConnectionCloser implements OnApplicationShutdown {
  constructor(@Inject(INFRASTRUCTURE) private readonly infrastructure: IdentityInfrastructure) {}

  async onApplicationShutdown(): Promise<void> {
    await this.infrastructure.prisma.$disconnect();
    this.infrastructure.redis.disconnect();
  }
}

@Module({})
export class IdentityModule {
  static register(infrastructure: IdentityInfrastructure): DynamicModule {
    const { config, clock, ids, prisma, redis, signingKeys, passwordHasher, logger } =
      infrastructure;

    const users = new PrismaUserRepository(prisma);
    const sessions = new RedisRefreshSessionStore(redis);
    const tokenHasher = new Sha256TokenHasher();
    const policy = config.session;
    const sessionTokens = new SessionTokens(
      sessions,
      new JoseAccessTokenIssuer(
        signingKeys.active,
        {
          issuer: config.jwt.issuer,
          audience: config.jwt.audience,
          ttlSeconds: config.jwt.accessTokenTtlSeconds,
        },
        ids,
      ),
      tokenHasher,
      new RandomSecretGenerator(),
      ids,
      clock,
      policy,
    );
    // Read per request, so a retired key stops verifying once its time is up, without a restart.
    const jwks = (): JSONWebKeySet => signingKeys.jwksAt(clock.now());
    const ownKeys: JWTVerifyGetKey = (header, token) => localJwks(jwks())(header, token);

    return {
      module: IdentityModule,
      imports: [
        AuthModule.register({
          useFactory: () => ({
            keys: ownKeys,
            issuer: config.jwt.issuer,
            audience: config.jwt.audience,
            clock,
          }),
        }),
        HealthModule.register({
          useFactory: () => ({
            logger,
            indicators: [
              {
                name: 'database',
                check: async () => {
                  await prisma.$queryRaw`SELECT 1`;
                },
              },
              {
                name: 'redis',
                check: async () => {
                  await redis.ping();
                },
              },
            ],
          }),
        }),
      ],
      controllers: [AuthController, JwksController],
      providers: [
        { provide: INFRASTRUCTURE, useValue: infrastructure },
        { provide: CLOCK, useValue: clock },
        { provide: LOGGER, useValue: logger },
        { provide: JWKS, useValue: jwks },
        ConnectionCloser,
        {
          provide: RegisterCustomer,
          useValue: new RegisterCustomer(users, passwordHasher, ids, clock),
        },
        {
          provide: Login,
          useValue: new Login(
            users,
            passwordHasher,
            new RedisLoginAttemptStore(redis),
            tokenHasher,
            sessionTokens,
            clock,
          ),
        },
        {
          provide: RefreshUserSession,
          useValue: new RefreshUserSession(
            users,
            sessions,
            sessionTokens,
            tokenHasher,
            clock,
            policy,
          ),
        },
        { provide: Logout, useValue: new Logout(sessions) },
        { provide: LogoutAll, useValue: new LogoutAll(sessions) },
        { provide: GetMe, useValue: new GetMe(users) },
        { provide: ListSessions, useValue: new ListSessions(sessions, clock) },
        { provide: RevokeSession, useValue: new RevokeSession(sessions) },
      ],
    };
  }
}
