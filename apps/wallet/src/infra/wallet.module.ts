import {
  type DynamicModule,
  Inject,
  Injectable,
  Module,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { AuthModule } from '@mall/auth';
import { HealthModule } from '@mall/http';
import type { Clock, IdGenerator } from '@mall/kernel';
import type { Logger } from '@mall/logger';
import type { MessagingRuntime } from '@mall/messaging';
import type { Redis } from 'ioredis';
import type { JWTVerifyGetKey } from 'jose';
import { AdjustBalance } from '../application/ledger-operations';
import type { BalanceCache, EarningRuleRepository, Ledger } from '../application/ports';
import { GetBalance, GetStatement, GetWallet } from '../application/queries';
import {
  ChangeEarningRule,
  CreateEarningRule,
  DeleteEarningRule,
  GetEarningRule,
  ListEarningRules,
} from '../application/rules';
import type { WalletConfig } from './config';
import {
  AdminWalletsController,
  EarningRulesController,
  LOGGER,
  WalletController,
} from './http/controllers';
import type { PrismaClient } from './prisma/generated/client';

export interface WalletInfrastructure {
  config: WalletConfig;
  logger: Logger;
  clock: Clock;
  ids: IdGenerator;
  prisma: PrismaClient;
  redis: Redis;
  accessTokenKeys: JWTVerifyGetKey;
  ledger: Ledger;
  rules: EarningRuleRepository;
  cache: BalanceCache;
  messaging: MessagingRuntime;
}

const INFRASTRUCTURE = Symbol('INFRASTRUCTURE');

@Injectable()
class Lifecycle implements OnApplicationBootstrap, OnApplicationShutdown {
  constructor(@Inject(INFRASTRUCTURE) private readonly infrastructure: WalletInfrastructure) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.infrastructure.messaging.start();
  }

  // The consumers and the relay use the database, so they stop before Prisma does.
  async onApplicationShutdown(): Promise<void> {
    await this.infrastructure.messaging.stop();
    await this.infrastructure.prisma.$disconnect();
    this.infrastructure.redis.disconnect();
  }
}

@Module({})
export class WalletModule {
  static register(infrastructure: WalletInfrastructure): DynamicModule {
    const { config, clock, ids, prisma, redis, logger, messaging, ledger, rules, cache } =
      infrastructure;

    return {
      module: WalletModule,
      imports: [
        AuthModule.register({
          useFactory: () => ({
            keys: infrastructure.accessTokenKeys,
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
                name: 'cache',
                // Without it every balance is read from the database (ADR 0018).
                critical: false,
                check: async () => {
                  await redis.ping();
                },
              },
              {
                name: 'broker',
                // The API only needs the database: debit answers wait in the outbox.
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
      controllers: [WalletController, AdminWalletsController, EarningRulesController],
      providers: [
        { provide: INFRASTRUCTURE, useValue: infrastructure },
        { provide: LOGGER, useValue: logger },
        Lifecycle,
        { provide: GetBalance, useValue: new GetBalance(ledger, cache) },
        { provide: GetWallet, useValue: new GetWallet(ledger) },
        { provide: GetStatement, useValue: new GetStatement(ledger) },
        { provide: AdjustBalance, useValue: new AdjustBalance(ledger, cache, ids, clock) },
        { provide: CreateEarningRule, useValue: new CreateEarningRule(rules, ids, clock) },
        { provide: ChangeEarningRule, useValue: new ChangeEarningRule(rules, clock) },
        { provide: DeleteEarningRule, useValue: new DeleteEarningRule(rules, clock) },
        { provide: ListEarningRules, useValue: new ListEarningRules(rules) },
        { provide: GetEarningRule, useValue: new GetEarningRule(rules) },
      ],
    };
  }
}
