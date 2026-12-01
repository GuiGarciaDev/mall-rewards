import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { customer, userRepositoryContract } from '../../../test/contracts/user-repository.contract';
import { queryRows, startDatabase, truncateUsers } from '../../../test/support';
import { UserAlreadyExistsError } from '../../application/errors';
import type { PrismaClient } from './generated/client';
import { PrismaUserRepository } from './prisma-user.repository';

describe('PrismaUserRepository', () => {
  let container: StartedPostgreSqlContainer;
  let url: string;
  let prisma: PrismaClient;

  beforeAll(async () => {
    ({ container, url, prisma } = await startDatabase());
  });

  afterAll(async () => {
    await prisma.$disconnect();
    await container.stop();
  });

  describe('contract', () => {
    userRepositoryContract(async () => {
      await truncateUsers(url);
      return new PrismaUserRepository(prisma);
    });
  });

  describe('database guarantees', () => {
    beforeEach(async () => {
      await truncateUsers(url);
    });

    it('FR-ID01: the UNIQUE constraint keeps exactly one of many simultaneous inserts of an email', async () => {
      const repository = new PrismaUserRepository(prisma);
      const cpfs = ['52998224725', '11144477735', '39053344705', '00000000191'];

      const results = await Promise.allSettled(
        cpfs.map((cpf) => repository.add(customer({ email: 'race@example.com', cpf }))),
      );

      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      const rejections = results.filter((result) => result.status === 'rejected');
      expect(rejections.map((result) => (result.reason as Error).constructor)).toEqual(
        Array.from({ length: 3 }, () => UserAlreadyExistsError),
      );
      await expect(
        queryRows(url, 'SELECT id FROM users WHERE email = $1', ['race@example.com']),
      ).resolves.toHaveLength(1);
    });

    it.each([
      ['a CPF with a non-digit', `'5299822472a'`, `'CUSTOMER'`, `'a@example.com'`],
      ['a customer without a CPF', 'NULL', `'CUSTOMER'`, `'b@example.com'`],
      ['an email with uppercase letters', `'52998224725'`, `'CUSTOMER'`, `'C@example.com'`],
    ])('the database itself refuses %s', async (_case, cpf, role, email) => {
      const insert = queryRows(
        url,
        `INSERT INTO users (id, name, email, cpf, password_hash, role, created_at)
         VALUES (gen_random_uuid(), 'Name', ${email}, ${cpf}, 'hash', ${role}, now())`,
      );

      await expect(insert).rejects.toMatchObject({ code: '23514' });
    });

    it('stores the CPF as 11 digits and the timestamps with millisecond precision', async () => {
      const user = customer({ cpf: '52998224725' });
      await new PrismaUserRepository(prisma).add(user);

      const [row] = await queryRows<{ cpf: string; created_at: Date }>(
        url,
        'SELECT cpf, created_at FROM users WHERE id = $1',
        [user.id],
      );

      expect(row).toEqual({ cpf: '52998224725', created_at: user.createdAt });
    });

    it('propagates errors that are not unique violations', async () => {
      const repository = new PrismaUserRepository(prisma);
      const user = customer({ name: 'x'.repeat(120) });
      await queryRows(url, 'ALTER TABLE users ALTER COLUMN name TYPE varchar(10)');

      try {
        await expect(repository.add(user)).rejects.not.toThrow(UserAlreadyExistsError);
      } finally {
        await queryRows(url, 'ALTER TABLE users ALTER COLUMN name TYPE varchar(120)');
      }
    });
  });
});
