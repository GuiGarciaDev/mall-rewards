import amqp from 'amqplib';
import { Redis } from 'ioredis';
import { MongoClient } from 'mongodb';
import { readFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { Client } from 'pg';

const env = parseEnv(readFileSync(path.resolve(__dirname, '../.env'), 'utf8'));

function required(name: string): string {
  const value = env[name];
  if (value === undefined) {
    throw new Error(`${name} is missing from .env`);
  }
  return value;
}

function postgres(user: string, database: string): Client {
  return new Client({
    host: '127.0.0.1',
    port: 5432,
    user,
    database,
    password: required(`${user.toUpperCase()}_DB_PASSWORD`),
  });
}

describe('local infrastructure started by npm run setup', () => {
  it('NFR-G25: exposes one PostgreSQL database per service, isolated from each other', async () => {
    const own = postgres('purchases', 'purchases');
    await own.connect();
    try {
      const result = await own.query<{ current_database: string }>('SELECT current_database()');
      expect(result.rows[0]?.current_database).toBe('purchases');
    } finally {
      await own.end();
    }

    await expect(postgres('purchases', 'wallet').connect()).rejects.toMatchObject({
      code: '42501',
    });
  });

  it('NFR-G25: runs MongoDB as a replica set with a writable primary for transactions', async () => {
    const client = await MongoClient.connect(required('MONGO_URL'));
    try {
      const collection = client.db('setup_check').collection<{ _id: string }>('items');
      await collection.deleteMany({});

      await client.withSession((session) =>
        session.withTransaction(async () => {
          await collection.insertOne({ _id: 'first' }, { session });
          await collection.insertOne({ _id: 'second' }, { session });
        }),
      );

      expect(await collection.countDocuments()).toBe(2);
    } finally {
      await client.db('setup_check').dropDatabase();
      await client.close();
    }
  });

  it.each([
    ['identity', 6379, 'IDENTITY_REDIS_PASSWORD'],
    ['gateway', 6380, 'GATEWAY_REDIS_PASSWORD'],
  ])(
    'NFR-G25 NFR-G31: the %s Redis requires its own password',
    async (_service, port, variable) => {
      expect(await rawRedisReply(port, 'PING')).toMatch(/^-NOAUTH/);

      const authenticated = new Redis({ host: '127.0.0.1', port, password: required(variable) });
      try {
        expect(await authenticated.ping()).toBe('PONG');
      } finally {
        authenticated.disconnect();
      }
    },
  );

  it('NFR-G25: accepts RabbitMQ connections only with the configured credentials', async () => {
    const url = `amqp://${required('RABBITMQ_USER')}:${required('RABBITMQ_PASSWORD')}@127.0.0.1:5672`;
    const connection = await amqp.connect(url);
    await connection.close();

    await expect(amqp.connect('amqp://guest:guest@127.0.0.1:5672')).rejects.toThrow(
      /ACCESS_REFUSED|403/,
    );
  });
});

function rawRedisReply(port: number, command: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port }, () => {
      socket.write(`${command}
`);
    });
    socket.once('data', (data) => {
      socket.destroy();
      resolve(data.toString());
    });
    socket.once('error', reject);
  });
}
