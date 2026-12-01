import amqp from 'amqplib';
import { Redis } from 'ioredis';
import { MongoClient } from 'mongodb';
import { Client } from 'pg';
import { eventually } from '../eventually';
import { startMongo } from './start-mongo';
import { startPostgres } from './start-postgres';
import { startRabbitMq } from './start-rabbitmq';
import { startRedis } from './start-redis';

describe('infrastructure containers', () => {
  it('starts a PostgreSQL that persists and queries data', async () => {
    const container = await startPostgres();
    const client = new Client({ connectionString: container.getConnectionUri() });
    await client.connect();

    try {
      await client.query('CREATE TABLE items (id int PRIMARY KEY, name text NOT NULL)');
      await client.query("INSERT INTO items VALUES (1, 'first'), (2, 'second')");
      const result = await client.query<{ name: string }>('SELECT name FROM items ORDER BY id');

      expect(result.rows).toEqual([{ name: 'first' }, { name: 'second' }]);
    } finally {
      await client.end();
      await container.stop();
    }
  });

  it('starts a MongoDB replica set that supports multi-document transactions', async () => {
    const { container, connectionString } = await startMongo();
    const client = await MongoClient.connect(connectionString);

    try {
      const collection = client.db('test').collection<{ _id: number }>('items');
      await collection.insertOne({ _id: 0 });

      await client.withSession((session) =>
        session.withTransaction(async () => {
          await collection.insertOne({ _id: 1 }, { session });
          await collection.insertOne({ _id: 2 }, { session });
        }),
      );

      const aborted = client.withSession((session) =>
        session.withTransaction(async () => {
          await collection.insertOne({ _id: 3 }, { session });
          await collection.insertOne({ _id: 0 }, { session });
        }),
      );
      await expect(aborted).rejects.toThrow(/duplicate key/);

      const ids = await collection
        .find()
        .sort({ _id: 1 })
        .map((item) => item._id)
        .toArray();
      expect(ids).toEqual([0, 1, 2]);
    } finally {
      await client.close();
      await container.stop();
    }
  });

  it('starts a Redis that stores and expires keys', async () => {
    const container = await startRedis();
    const redis = new Redis(container.getConnectionUrl());

    try {
      await redis.set('greeting', 'hello', 'EX', 60);

      expect(await redis.get('greeting')).toBe('hello');
      expect(await redis.ttl('greeting')).toBeGreaterThan(0);
    } finally {
      redis.disconnect();
      await container.stop();
    }
  });

  it('starts a RabbitMQ that routes messages to a queue', async () => {
    const container = await startRabbitMq();
    const connection = await amqp.connect(container.getAmqpUrl());

    try {
      const channel = await connection.createChannel();
      await channel.assertQueue('items');
      channel.sendToQueue('items', Buffer.from('payload'));

      const message = await eventually(async () => {
        const received = await channel.get('items', { noAck: true });
        expect(received).not.toBe(false);
        return received as amqp.GetMessage;
      });

      expect(message.content.toString()).toBe('payload');
    } finally {
      await connection.close();
      await container.stop();
    }
  });
});
