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
import {
  AdjustRewardStock,
  BrowseCatalog,
  ChangeReward,
  CreateReward,
  GetCatalogReward,
  GetReward,
  ListRewards,
} from '../application/catalog';
import type {
  Catalog,
  RedemptionLock,
  RedemptionRepository,
  StoreDirectory,
  Transactions,
  VoucherRepository,
} from '../application/ports';
import { GetRedemption, RequestRedemption } from '../application/redemptions';
import { GetMyVoucher, ListMyVouchers, UseVoucher } from '../application/vouchers';
import type { RewardsConfig } from './config';
import {
  AdminRewardsController,
  AdminVouchersController,
  CatalogController,
  LOGGER,
  RedemptionsController,
  VouchersController,
} from './http/controllers';
import type { RewardsModels } from './mongo/models';

export interface RewardsInfrastructure {
  config: RewardsConfig;
  logger: Logger;
  clock: Clock;
  ids: IdGenerator;
  models: RewardsModels;
  redis: Redis;
  accessTokenKeys: JWTVerifyGetKey;
  catalog: Catalog;
  stores: StoreDirectory;
  redemptions: RedemptionRepository;
  vouchers: VoucherRepository;
  transactions: Transactions;
  lock: RedemptionLock;
  messaging: MessagingRuntime;
}

const INFRASTRUCTURE = Symbol('INFRASTRUCTURE');

@Injectable()
class Lifecycle implements OnApplicationBootstrap, OnApplicationShutdown {
  constructor(@Inject(INFRASTRUCTURE) private readonly infrastructure: RewardsInfrastructure) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.infrastructure.messaging.start();
  }

  // The consumers, the relay and the timeout job use MongoDB, so they stop before it does.
  async onApplicationShutdown(): Promise<void> {
    await this.infrastructure.messaging.stop();
    await this.infrastructure.models.connection.close();
    this.infrastructure.redis.disconnect();
  }
}

@Module({})
export class RewardsModule {
  static register(infrastructure: RewardsInfrastructure): DynamicModule {
    const {
      config,
      clock,
      ids,
      models,
      redis,
      logger,
      messaging,
      catalog,
      stores,
      redemptions,
      vouchers,
      transactions,
      lock,
    } = infrastructure;

    return {
      module: RewardsModule,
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
                  const db = models.connection.db;
                  if (db === undefined) {
                    throw new Error('not connected to MongoDB');
                  }
                  await db.admin().ping();
                },
              },
              {
                name: 'lock',
                // Without it the unique index and the conditional stock decrement still decide.
                critical: false,
                check: async () => {
                  await redis.ping();
                },
              },
              {
                name: 'broker',
                // Redemptions wait in the outbox; the timeout job fails the ones left unanswered.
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
      controllers: [
        CatalogController,
        RedemptionsController,
        VouchersController,
        AdminRewardsController,
        AdminVouchersController,
      ],
      providers: [
        { provide: INFRASTRUCTURE, useValue: infrastructure },
        { provide: LOGGER, useValue: logger },
        Lifecycle,
        { provide: CreateReward, useValue: new CreateReward(catalog, stores, ids, clock) },
        { provide: ChangeReward, useValue: new ChangeReward(catalog, stores, clock) },
        { provide: AdjustRewardStock, useValue: new AdjustRewardStock(catalog, stores) },
        { provide: GetReward, useValue: new GetReward(catalog, stores) },
        { provide: ListRewards, useValue: new ListRewards(catalog, stores) },
        { provide: BrowseCatalog, useValue: new BrowseCatalog(catalog, stores, clock) },
        { provide: GetCatalogReward, useValue: new GetCatalogReward(catalog, stores, clock) },
        {
          provide: RequestRedemption,
          useValue: new RequestRedemption(
            catalog,
            stores,
            redemptions,
            transactions,
            lock,
            ids,
            clock,
            { debitTimeoutMs: config.redemption.debitTimeoutMs },
          ),
        },
        { provide: GetRedemption, useValue: new GetRedemption(redemptions) },
        { provide: ListMyVouchers, useValue: new ListMyVouchers(vouchers, clock) },
        { provide: GetMyVoucher, useValue: new GetMyVoucher(vouchers, clock) },
        { provide: UseVoucher, useValue: new UseVoucher(vouchers, clock) },
      ],
    };
  }
}
