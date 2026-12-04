import type { INestApplication } from '@nestjs/common';
import { createLogger } from '@mall/logger';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { StartedRedisContainer } from '@testcontainers/redis';
import type { Redis } from 'ioredis';
import request from 'supertest';
import type { PrismaClient } from '../src/infra/prisma/generated/client';
import { startApp, startDatabase, startRedisClient, testConfig } from './support';

describe('identity readiness', () => {
  let database: { container: StartedPostgreSqlContainer; url: string; prisma: PrismaClient };
  let cache: { container: StartedRedisContainer; url: string; redis: Redis };
  let app: INestApplication;

  beforeAll(async () => {
    [database, cache] = await Promise.all([startDatabase(), startRedisClient()]);
    cache.redis.disconnect();
    app = await startApp(testConfig(database.url, cache.url), {
      logger: createLogger({ service: 'identity', level: 'silent' }),
    });
  });

  afterAll(async () => {
    await app.close();
    await database.container.stop();
  });

  it('NFR-G18: /health/ready answers 503 once Redis is gone, while /health/live stays 200', async () => {
    const before = await request(app.getHttpServer()).get('/health/ready');
    await cache.container.stop();

    const after = await request(app.getHttpServer()).get('/health/ready');
    const live = await request(app.getHttpServer()).get('/health/live');

    expect(before.status).toBe(200);
    expect(after.status).toBe(503);
    expect(after.body).toEqual({
      status: 'error',
      checks: { database: 'up', redis: 'down', broker: 'down' },
    });
    expect(live.status).toBe(200);
  });
});
