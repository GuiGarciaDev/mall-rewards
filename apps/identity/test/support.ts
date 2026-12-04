import type { INestApplication } from '@nestjs/common';
import { startPostgres, startRedis } from '@mall/testing';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { StartedRedisContainer } from '@testcontainers/redis';
import { Redis } from 'ioredis';
import { spawnSync } from 'node:child_process';
import { argon2Sync, generateKeyPairSync, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { Client } from 'pg';
import { type IdentityConfig, loadIdentityConfig } from '../src/infra/config';
import { createIdentityApp, type InfrastructureOverrides } from '../src/infra/create-app';
import { retentionMs, SigningKeySet } from '../src/infra/jwt/key-set';
import { type SigningKey, signingKeyFromPem } from '../src/infra/jwt/signing-key';
import { createPrismaClient } from '../src/infra/prisma/create-prisma-client';
import type { PrismaClient } from '../src/infra/prisma/generated/client';

const repositoryRoot = path.resolve(__dirname, '../../..');

export function migrate(databaseUrl: string): void {
  const result = spawnSync(
    process.execPath,
    [
      path.join(repositoryRoot, 'node_modules/prisma/build/index.js'),
      'migrate',
      'deploy',
      '--config',
      path.join(repositoryRoot, 'apps/identity/prisma.config.ts'),
    ],
    { env: { ...process.env, IDENTITY_DATABASE_URL: databaseUrl }, encoding: 'utf8' },
  );
  if (result.status !== 0) {
    throw new Error(`prisma migrate deploy failed:\n${result.stdout}\n${result.stderr}`);
  }
}

export async function startDatabase(): Promise<{
  container: StartedPostgreSqlContainer;
  url: string;
  prisma: PrismaClient;
}> {
  const container = await startPostgres();
  const url = container.getConnectionUri();
  migrate(url);
  return { container, url, prisma: createPrismaClient(url) };
}

export async function startRedisClient(): Promise<{
  container: StartedRedisContainer;
  url: string;
  redis: Redis;
}> {
  const container = await startRedis();
  const url = container.getConnectionUrl();
  return { container, url, redis: new Redis(url) };
}

export async function truncateUsers(url: string): Promise<void> {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    await client.query('TRUNCATE TABLE users, outbox_messages');
  } finally {
    await client.end();
  }
}

export async function queryRows<T extends object>(
  url: string,
  sql: string,
  values: unknown[] = [],
): Promise<T[]> {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    return (await client.query<T>(sql, values)).rows;
  } finally {
    await client.end();
  }
}

let cachedKey: Promise<SigningKey> | undefined;

export function newSigningKey(): Promise<SigningKey> {
  return signingKeyFromPem(
    generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    }).privateKey,
  );
}

/** A real RSA key, generated once per test file: key generation is slow. */
export function testSigningKey(): Promise<SigningKey> {
  cachedKey ??= newSigningKey();
  return cachedKey;
}

/** Nothing listens there: the relay keeps retrying and the events stay in the outbox. */
export const NO_BROKER_URL = 'amqp://guest:guest@127.0.0.1:1';

export function testConfig(
  databaseUrl: string,
  redisUrl: string,
  rabbitmqUrl: string = NO_BROKER_URL,
): IdentityConfig {
  return loadIdentityConfig({
    IDENTITY_DATABASE_URL: databaseUrl,
    IDENTITY_REDIS_URL: redisUrl,
    IDENTITY_RABBITMQ_URL: rabbitmqUrl,
    OUTBOX_RELAY_INTERVAL_MS: '100',
    IDENTITY_JWT_PRIVATE_KEY: Buffer.from(
      '-----BEGIN PRIVATE KEY-----\nunused, the key is injected\n-----END PRIVATE KEY-----\n',
    ).toString('base64'),
    LOG_LEVEL: 'silent',
  });
}

export async function startApp(
  config: IdentityConfig,
  overrides: InfrastructureOverrides,
): Promise<INestApplication> {
  const app = await createIdentityApp(config, {
    signingKeys: new SigningKeySet(await testSigningKey(), null, [], retentionMs(900)),
    ...overrides,
  });
  await app.init();
  return app;
}

/**
 * Verifies a PHC-formatted argon2 hash with Node's own argon2, an implementation independent from
 * the library that produced it.
 */
export function verifyArgon2Independently(phc: string, password: string): boolean {
  const match =
    /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/.exec(phc);
  if (match === null) {
    throw new Error(`not an argon2id v19 PHC string: ${phc.slice(0, 20)}...`);
  }
  const [, memory, passes, parallelism, salt, hash] = match as unknown as string[];
  const expected = Buffer.from(hash as string, 'base64');
  const actual = argon2Sync('argon2id', {
    message: password,
    nonce: Buffer.from(salt as string, 'base64'),
    memory: Number(memory),
    passes: Number(passes),
    parallelism: Number(parallelism),
    tagLength: expected.length,
  });
  return timingSafeEqual(actual, expected);
}

export function generateCpf(seed: number): string {
  const base = String(100_000_000 + (seed % 899_999_999)).padStart(9, '0');
  const digits = Array.from(base, Number);
  for (const length of [9, 10]) {
    const sum = digits
      .slice(0, length)
      .reduce((total, digit, i) => total + digit * (length + 1 - i), 0);
    const rest = sum % 11;
    digits.push(rest < 2 ? 0 : 11 - rest);
  }
  return digits.join('');
}
