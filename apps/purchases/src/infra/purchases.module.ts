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
import type { JWTVerifyGetKey } from 'jose';
import { ReprocessValidationDeadLetters } from '../application/operations';
import type {
  PurchaseRepository,
  StoreRepository,
  ValidationDeadLetters,
} from '../application/ports';
import { ListReviewQueue, ResolveReview } from '../application/review';
import { GetStore, ListStores, RegisterStore, UpdateStore } from '../application/stores';
import {
  GetCustomerPurchase,
  ListCustomerPurchases,
  SubmitPurchase,
} from '../application/submission';
import type { PurchasesConfig } from './config';
import {
  LOGGER,
  PurchasesController,
  ReviewController,
  StoresController,
} from './http/controllers';
import type { PrismaClient } from './prisma/generated/client';

export interface PurchasesInfrastructure {
  config: PurchasesConfig;
  logger: Logger;
  clock: Clock;
  ids: IdGenerator;
  prisma: PrismaClient;
  accessTokenKeys: JWTVerifyGetKey;
  purchases: PurchaseRepository;
  stores: StoreRepository;
  deadLetters: ValidationDeadLetters;
  messaging: MessagingRuntime;
}

const INFRASTRUCTURE = Symbol('INFRASTRUCTURE');

@Injectable()
class Lifecycle implements OnApplicationBootstrap, OnApplicationShutdown {
  constructor(@Inject(INFRASTRUCTURE) private readonly infrastructure: PurchasesInfrastructure) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.infrastructure.messaging.start();
  }

  // The worker and the relay use the database, so they stop before Prisma does.
  async onApplicationShutdown(): Promise<void> {
    await this.infrastructure.messaging.stop();
    await this.infrastructure.prisma.$disconnect();
  }
}

@Module({})
export class PurchasesModule {
  static register(infrastructure: PurchasesInfrastructure): DynamicModule {
    const { config, clock, ids, prisma, logger, messaging, purchases, stores } = infrastructure;

    return {
      module: PurchasesModule,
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
                name: 'broker',
                // Submissions only need the database: their messages wait in the outbox.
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
      controllers: [PurchasesController, StoresController, ReviewController],
      providers: [
        { provide: INFRASTRUCTURE, useValue: infrastructure },
        { provide: LOGGER, useValue: logger },
        Lifecycle,
        { provide: SubmitPurchase, useValue: new SubmitPurchase(purchases, ids, clock) },
        { provide: ListCustomerPurchases, useValue: new ListCustomerPurchases(purchases) },
        { provide: GetCustomerPurchase, useValue: new GetCustomerPurchase(purchases) },
        { provide: RegisterStore, useValue: new RegisterStore(stores, ids, clock) },
        { provide: UpdateStore, useValue: new UpdateStore(stores, clock) },
        { provide: GetStore, useValue: new GetStore(stores) },
        { provide: ListStores, useValue: new ListStores(stores) },
        { provide: ListReviewQueue, useValue: new ListReviewQueue(purchases) },
        { provide: ResolveReview, useValue: new ResolveReview(purchases, stores, clock) },
        {
          provide: ReprocessValidationDeadLetters,
          useValue: new ReprocessValidationDeadLetters(infrastructure.deadLetters),
        },
      ],
    };
  }
}
