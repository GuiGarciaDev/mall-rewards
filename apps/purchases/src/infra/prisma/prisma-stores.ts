import type { Outgoing } from '@mall/contracts';
import type { Clock } from '@mall/kernel';
import type { EventOutboxWriter } from '@mall/messaging';
import {
  StoreAlreadyRegisteredError,
  StoreChangedConcurrentlyError,
} from '../../application/errors';
import type {
  Customer,
  CustomerDirectory,
  Page,
  PageRequest,
  StoreRepository,
} from '../../application/ports';
import { Cnpj } from '../../domain/cnpj';
import { Store, storeCategoryOf } from '../../domain/store';
import { UNIQUE_CONSTRAINT_VIOLATION } from './create-prisma-client';
import { Prisma, type PrismaClient, type Store as StoreRow } from './generated/client';

export class PrismaStoreRepository implements StoreRepository {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly events: EventOutboxWriter,
  ) {}

  async add(store: Store, events: readonly Outgoing[]): Promise<void> {
    try {
      await this.prisma.$transaction(async (transaction) => {
        await transaction.store.create({ data: rowOf(store) });
        await this.events.add(transaction, events);
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === UNIQUE_CONSTRAINT_VIOLATION
      ) {
        throw new StoreAlreadyRegisteredError();
      }
      throw error;
    }
  }

  async save(store: Store, events: readonly Outgoing[]): Promise<void> {
    await this.prisma.$transaction(async (transaction) => {
      const { count } = await transaction.store.updateMany({
        where: { id: store.id, revision: store.revision - 1 },
        data: {
          name: store.name,
          category: store.category,
          active: store.active,
          revision: store.revision,
          updatedAt: store.updatedAt,
        },
      });
      if (count === 0) {
        throw new StoreChangedConcurrentlyError();
      }
      await this.events.add(transaction, events);
    });
  }

  async findById(id: string): Promise<Store | null> {
    const row = await this.prisma.store.findUnique({ where: { id } });
    return row === null ? null : toDomain(row);
  }

  async findByCnpj(cnpj: Cnpj): Promise<Store | null> {
    const row = await this.prisma.store.findUnique({ where: { cnpj: cnpj.value } });
    return row === null ? null : toDomain(row);
  }

  async list(page: PageRequest): Promise<Page<Store>> {
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.store.findMany({
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        skip: (page.page - 1) * page.pageSize,
        take: page.pageSize,
      }),
      this.prisma.store.count(),
    ]);
    return { items: rows.map(toDomain), total };
  }
}

export class PrismaCustomerDirectory implements CustomerDirectory {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly clock: Clock,
  ) {}

  async find(customerId: string): Promise<Customer | null> {
    const row = await this.prisma.customer.findUnique({ where: { id: customerId } });
    return row === null ? null : { id: row.id, cpf: row.cpf };
  }

  async register(customer: Customer): Promise<void> {
    await this.prisma.customer.createMany({
      data: [{ id: customer.id, cpf: customer.cpf, registeredAt: this.clock.now() }],
      skipDuplicates: true,
    });
  }
}

function rowOf(store: Store): StoreRow {
  const props = store.toProps();
  return { ...props, cnpj: props.cnpj.value };
}

function toDomain(row: StoreRow): Store {
  return Store.restore({
    id: row.id,
    name: row.name,
    cnpj: Cnpj.create(row.cnpj),
    category: storeCategoryOf(row.category),
    active: row.active,
    revision: row.revision,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  });
}
