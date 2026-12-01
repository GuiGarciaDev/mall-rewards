import { ConcurrentUpdateError, UserAlreadyExistsError } from '../../application/errors';
import type { UserRepository } from '../../application/ports';
import { Cpf } from '../../domain/cpf';
import { Email } from '../../domain/email';
import { User } from '../../domain/user';
import { Prisma, type PrismaClient, type User as UserRow } from './generated/client';

const UNIQUE_CONSTRAINT_VIOLATION = 'P2002';

export class PrismaUserRepository implements UserRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async add(user: User): Promise<void> {
    const props = user.toProps();
    try {
      await this.prisma.user.create({
        data: {
          id: props.id,
          name: props.name,
          email: props.email.value,
          cpf: props.cpf?.value ?? null,
          passwordHash: props.passwordHash,
          role: props.role,
          failedLoginAttempts: props.failedLoginAttempts,
          lockedUntil: props.lockedUntil,
          createdAt: props.createdAt,
          version: 0,
        },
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

  async update(user: User): Promise<void> {
    const props = user.toProps();
    const { count } = await this.prisma.user.updateMany({
      where: { id: props.id, version: props.version },
      data: {
        failedLoginAttempts: props.failedLoginAttempts,
        lockedUntil: props.lockedUntil,
        version: { increment: 1 },
      },
    });
    if (count === 0) {
      throw new ConcurrentUpdateError(props.id);
    }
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
    failedLoginAttempts: row.failedLoginAttempts,
    lockedUntil: row.lockedUntil,
    createdAt: row.createdAt,
    version: row.version,
  });
}
