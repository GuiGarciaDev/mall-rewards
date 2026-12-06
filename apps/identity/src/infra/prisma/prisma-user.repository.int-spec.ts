import { outgoing, UserRegistered } from '@mall/contracts';
import { SequentialIdGenerator } from '@mall/testing';
import { SystemClock } from '@mall/kernel';
import { EventOutboxWriter, PostgresOutbox } from '@mall/messaging';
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
  const clock = new SystemClock();
  const repositoryOf = (client: PrismaClient) =>
    new PrismaUserRepository(
      client,
      new EventOutboxWriter(new PostgresOutbox(clock), new SequentialIdGenerator(), clock),
    );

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
      return repositoryOf(prisma);
    });
  });

  describe('database guarantees', () => {
    beforeEach(async () => {
      await truncateUsers(url);
    });

    const registered = (user: ReturnType<typeof customer>, userId = user.id) =>
      outgoing(UserRegistered, {
        userId,
        role: 'CUSTOMER',
        cpf: '52998224725',
        registeredAt: user.createdAt.toISOString(),
      });

    it('FR-ID12 NFR-G09: stores the user and its UserRegistered, pending, in one transaction', async () => {
      const user = customer();

      await repositoryOf(prisma).add(user, [registered(user)]);

      const rows = await queryRows<{ message_type: string; body: { payload: unknown } }>(
        url,
        'SELECT message_type, exchange, routing_key, body, published_at FROM outbox_messages',
      );
      expect(rows).toEqual([
        {
          message_type: 'UserRegistered',
          exchange: 'mall.events',
          routing_key: 'UserRegistered',
          body: expect.objectContaining({
            eventType: 'UserRegistered',
            eventVersion: 1,
            payload: registered(user).payload,
          }) as unknown,
          published_at: null,
        },
      ]);
      expect(UserRegistered.envelope.safeParse(rows[0]?.body).success).toBe(true);
    });

    it('NFR-G09: a failure after the user insert, inside the transaction, leaves neither the user nor the event', async () => {
      const user = customer();

      await expect(
        repositoryOf(prisma).add(user, [registered(user), registered(user, 'not-a-uuid')]),
      ).rejects.toThrow();

      await expect(queryRows(url, 'SELECT id FROM users')).resolves.toEqual([]);
      await expect(queryRows(url, 'SELECT id FROM outbox_messages')).resolves.toEqual([]);
    });

    it('NFR-G09: a user refused as a conflict writes no event', async () => {
      const first = customer();
      await repositoryOf(prisma).add(first, [registered(first)]);
      const duplicate = customer({ email: first.email.value, cpf: '11144477735' });

      await expect(repositoryOf(prisma).add(duplicate, [registered(duplicate)])).rejects.toThrow(
        UserAlreadyExistsError,
      );

      await expect(queryRows(url, 'SELECT id FROM outbox_messages')).resolves.toHaveLength(1);
    });

    it('FR-ID01: the UNIQUE constraint keeps exactly one of many simultaneous inserts of an email', async () => {
      const repository = repositoryOf(prisma);
      const cpfs = ['52998224725', '11144477735', '39053344705', '00000000191'];

      const results = await Promise.allSettled(
        cpfs.map((cpf) => repository.add(customer({ email: 'race@example.com', cpf }), [])),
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
      await repositoryOf(prisma).add(user, []);

      const [row] = await queryRows<{ cpf: string; created_at: Date }>(
        url,
        'SELECT cpf, created_at FROM users WHERE id = $1',
        [user.id],
      );

      expect(row).toEqual({ cpf: '52998224725', created_at: user.createdAt });
    });

    it('propagates errors that are not unique violations', async () => {
      const repository = repositoryOf(prisma);
      const user = customer({ name: 'x'.repeat(120) });
      await queryRows(url, 'ALTER TABLE users ALTER COLUMN name TYPE varchar(10)');

      try {
        await expect(repository.add(user, [])).rejects.not.toThrow(UserAlreadyExistsError);
      } finally {
        await queryRows(url, 'ALTER TABLE users ALTER COLUMN name TYPE varchar(120)');
      }
    });
  });
});
