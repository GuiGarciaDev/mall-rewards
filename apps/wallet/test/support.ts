import type { INestApplication } from '@nestjs/common';
import type { Clock } from '@mall/kernel';
import { createLogger } from '@mall/logger';
import { startPostgres } from '@mall/testing';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { createLocalJWKSet, exportJWK, generateKeyPair, type JWTVerifyGetKey, SignJWT } from 'jose';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { Client } from 'pg';
import { loadWalletConfig, type WalletConfig } from '../src/infra/config';
import { createWalletApp, type InfrastructureOverrides } from '../src/infra/create-app';
import { createPrismaClient } from '../src/infra/prisma/create-prisma-client';
import type { PrismaClient } from '../src/infra/prisma/generated/client';

const repositoryRoot = path.resolve(__dirname, '../../..');

/** Nothing listens there: the service runs as when the broker is away. */
export const NO_BROKER_URL = 'amqp://guest:guest@127.0.0.1:1';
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
      path.join(repositoryRoot, 'apps/wallet/prisma.config.ts'),
    ],
    { env: { ...process.env, WALLET_DATABASE_URL: databaseUrl }, encoding: 'utf8' },
  );
  if (result.status !== 0) {
    throw new Error(`prisma migrate deploy failed:\n${result.stdout}\n${result.stderr}`);
  }
}

export interface Database {
  container: StartedPostgreSqlContainer;
  url: string;
  prisma: PrismaClient;
}

export async function startDatabase(): Promise<Database> {
  const container = await startPostgres();
  const url = container.getConnectionUri();
  migrate(url);
  return { container, url, prisma: createPrismaClient(url) };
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

export function testConfig(env: Record<string, string>): WalletConfig {
  return loadWalletConfig({
    LOG_LEVEL: 'silent',
    WALLET_RABBITMQ_URL: NO_BROKER_URL,
    WALLET_JWKS_URL: 'http://127.0.0.1:1/.well-known/jwks.json',
    OUTBOX_RELAY_INTERVAL_MS: '100',
    ...env,
  });
}

export async function startApp(
  config: WalletConfig,
  overrides: InfrastructureOverrides = {},
): Promise<INestApplication> {
  const app = await createWalletApp(config, {
    logger: createLogger({ service: 'wallet', level: 'silent' }),
    ...overrides,
  });
  await app.init();
  return app;
}

/**
 * Signs access tokens as Identity would, issued at the clock the app verifies them with and valid
 * for a year of it, so a test can move the clock days ahead.
 */
export interface TokenFactory {
  keys: JWTVerifyGetKey;
  sign(userId: string, role?: 'CUSTOMER' | 'ADMIN'): Promise<string>;
}

const YEAR_SECONDS = 365 * 24 * 60 * 60;

export async function createTokenFactory(clock: Clock): Promise<TokenFactory> {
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
        .setIssuedAt(Math.floor(clock.now().getTime() / 1000))
        .setExpirationTime(Math.floor(clock.now().getTime() / 1000) + YEAR_SECONDS)
        .sign(privateKey),
  };
}
