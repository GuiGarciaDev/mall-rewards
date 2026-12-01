import { startPostgres } from '@mall/testing';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import path from 'node:path';
import { Client } from 'pg';

const services = ['identity', 'purchases', 'wallet'] as const;
const passwordOf = (service: string): string => `${service}-test-password`;

describe('PostgreSQL init script', () => {
  let container: StartedPostgreSqlContainer;

  beforeAll(async () => {
    container = await startPostgres((postgres) =>
      postgres
        .withEnvironment({
          IDENTITY_DB_PASSWORD: passwordOf('identity'),
          PURCHASES_DB_PASSWORD: passwordOf('purchases'),
          WALLET_DB_PASSWORD: passwordOf('wallet'),
        })
        .withCopyFilesToContainer([
          {
            source: path.join(__dirname, 'init-databases.sh'),
            target: '/docker-entrypoint-initdb.d/10-init-databases.sh',
            mode: 0o755,
          },
        ]),
    );
  });

  afterAll(async () => {
    await container.stop();
  });

  async function connect(user: string, database: string, password = passwordOf(user)) {
    const client = new Client({
      host: container.getHost(),
      port: container.getPort(),
      user,
      password,
      database,
    });
    await client.connect();
    return client;
  }

  it.each(services)(
    'NFR-G02: lets the %s service create and use tables in its own database',
    async (service) => {
      const client = await connect(service, service);
      try {
        await client.query('CREATE TABLE ownership_check (id int PRIMARY KEY)');
        await client.query('INSERT INTO ownership_check VALUES (1)');
        const result = await client.query<{ count: string }>(
          'SELECT count(*) FROM ownership_check',
        );

        expect(result.rows[0]?.count).toBe('1');
      } finally {
        await client.end();
      }
    },
  );

  it.each([
    ['identity', 'purchases'],
    ['identity', 'wallet'],
    ['purchases', 'identity'],
    ['purchases', 'wallet'],
    ['wallet', 'identity'],
    ['wallet', 'purchases'],
  ])('NFR-G02: denies the %s service access to the %s database', async (user, database) => {
    await expect(connect(user, database)).rejects.toMatchObject({ code: '42501' });
  });

  it('rejects a service connecting with another service password', async () => {
    await expect(connect('identity', 'identity', passwordOf('wallet'))).rejects.toMatchObject({
      code: '28P01',
    });
  });
});
