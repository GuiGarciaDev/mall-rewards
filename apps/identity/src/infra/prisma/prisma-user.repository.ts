import type { Outgoing } from '@mall/contracts';
import type { EventOutboxWriter } from '@mall/messaging';
import { UserAlreadyExistsError } from '../../application/errors';
import type { UserRepository } from '../../application/ports';
import { Cpf } from '../../domain/cpf';
import { Email } from '../../domain/email';
import { User } from '../../domain/user';
import { Prisma, type PrismaClient, type User as UserRow } from './generated/client';

const UNIQUE_CONSTRAINT_VIOLATION = 'P2002';

export class PrismaUserRepository implements UserRepository {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly events: EventOutboxWriter,
  ) {}

  async add(user: User, events: readonly Outgoing[]): Promise<void> {
    const props = user.toProps();
    try {
      await this.prisma.$transaction(async (transaction) => {
        await transaction.user.create({
          data: {
            id: props.id,
            name: props.name,
            email: props.email.value,
            cpf: props.cpf?.value ?? null,
            passwordHash: props.passwordHash,
            role: props.role,
            createdAt: props.createdAt,
          },
        });
        await this.events.add(transaction, events);
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === UNIQUE_CONSTRAINT_VIOLATION
      ) {
        throw new UserAlreadyExistsError();
      }
      throw error;
    }
  }

  async findById(id: string): Promise<User | null> {
    const row = await this.prisma.user.findUnique({ where: { id } });
    return row === null ? null : toDomain(row);
  }

  async findByEmail(email: Email): Promise<User | null> {
    const row = await this.prisma.user.findUnique({ where: { email: email.value } });
    return row === null ? null : toDomain(row);
  }
}

function toDomain(row: UserRow): User {
  return User.restore({
    id: row.id,
    name: row.name,
    email: Email.create(row.email),
    cpf: row.cpf === null ? null : Cpf.create(row.cpf),
    passwordHash: row.passwordHash,
    role: row.role,
    createdAt: row.createdAt,
  });
}
