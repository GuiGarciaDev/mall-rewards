import type { INestApplication } from '@nestjs/common';
import { createLogger } from '@mall/logger';
import { startPostgres } from '@mall/testing';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from 'jose';
import { createLocalJWKSet } from 'jose';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { Client } from 'pg';
import { loadPurchasesConfig, type PurchasesConfig } from '../src/infra/config';
import { createPurchasesApp, type InfrastructureOverrides } from '../src/infra/create-app';
import { createPrismaClient } from '../src/infra/prisma/create-prisma-client';
import type { PrismaClient } from '../src/infra/prisma/generated/client';

const repositoryRoot = path.resolve(__dirname, '../../..');

/** Nothing listens there: the service runs as when the broker is away. */
export const NO_BROKER_URL = 'amqp://guest:guest@127.0.0.1:1';
export const NO_SEFAZ_URL = 'http://127.0.0.1:1';
export const ISSUER = 'mall-rewards-identity';
export const AUDIENCE = 'mall-rewards';

export function migrate(databaseUrl: string): void {
  const result = spawnSync(
    process.execPath,
    [
      path.join(repositoryRoot, 'node_modules/prisma/build/index.js'),
      'migrate',
      'deploy',
      '--config',
      path.join(repositoryRoot, 'apps/purchases/prisma.config.ts'),
    ],
    { env: { ...process.env, PURCHASES_DATABASE_URL: databaseUrl }, encoding: 'utf8' },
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

const TABLES = [
  'purchases',
  'stores',
  'customers',
  'daily_submissions',
  'outbox_messages',
  'processed_messages',
];

export async function truncateAll(url: string): Promise<void> {
  await queryRows(url, `TRUNCATE TABLE ${TABLES.join(', ')}`);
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

export function testConfig(env: Record<string, string>): PurchasesConfig {
  return loadPurchasesConfig({
    LOG_LEVEL: 'silent',
    PURCHASES_RABBITMQ_URL: NO_BROKER_URL,
    PURCHASES_JWKS_URL: 'http://127.0.0.1:1/.well-known/jwks.json',
    SEFAZ_URL: NO_SEFAZ_URL,
    OUTBOX_RELAY_INTERVAL_MS: '100',
    ...env,
  });
}

export async function startApp(
  config: PurchasesConfig,
  overrides: InfrastructureOverrides = {},
): Promise<INestApplication> {
  const app = await createPurchasesApp(config, {
    logger: createLogger({ service: 'purchases', level: 'silent' }),
    ...overrides,
  });
  await app.init();
  return app;
}

/** Signs access tokens as Identity would, for customers and admins. */
export interface TokenFactory {
  keys: JWTVerifyGetKey;
  sign(userId: string, role?: 'CUSTOMER' | 'ADMIN'): Promise<string>;
}

export async function createTokenFactory(): Promise<TokenFactory> {
  const { privateKey, publicKey } = await generateKeyPair('RS256', { extractable: true });
  const jwk = { ...(await exportJWK(publicKey)), kid: 'test-key', alg: 'RS256', use: 'sig' };
  return {
    keys: createLocalJWKSet({ keys: [jwk] }),
    sign: (userId, role = 'CUSTOMER') =>
      new SignJWT({ role, sid: 'session-1' })
        .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
        .setSubject(userId)
        .setIssuer(ISSUER)
        .setAudience(AUDIENCE)
        .setIssuedAt()
        .setExpirationTime('15m')
        .sign(privateKey),
  };
}
