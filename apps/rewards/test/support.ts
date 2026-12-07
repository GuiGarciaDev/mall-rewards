import type { INestApplication } from '@nestjs/common';
import type { Clock } from '@mall/kernel';
import { createLogger } from '@mall/logger';
import { MONGO_OUTBOX_COLLECTION } from '@mall/messaging';
import { startMongo } from '@mall/testing';
import type { StartedMongoDBContainer } from '@testcontainers/mongodb';
import type { Db } from 'mongodb';
import { createLocalJWKSet, exportJWK, generateKeyPair, type JWTVerifyGetKey, SignJWT } from 'jose';
import { loadRewardsConfig, type RewardsConfig } from '../src/infra/config';
import { createRewardsApp, type InfrastructureOverrides } from '../src/infra/create-app';
import { connectMongo } from '../src/infra/mongo/connect';
import { migrate, type RewardsModels } from '../src/infra/mongo/models';

/** Nothing listens there: the service runs as when the broker is away. */
export const NO_BROKER_URL = 'amqp://guest:guest@127.0.0.1:1';
export const ISSUER = 'mall-rewards-identity';
export const AUDIENCE = 'mall-rewards';

export interface Database {
  container: StartedMongoDBContainer;
  url: string;
  /** A connection of the test's own, to set up and read state apart from the app's. */
  models: RewardsModels;
}

let databases = 0;

/** A replica set (NFR-RW02), migrated as the job would, with a database of its own. */
export async function startDatabase(): Promise<Database> {
  const { container, connectionString } = await startMongo();
  databases += 1;
  const url = new URL(connectionString);
  url.pathname = `/rewards_${String(databases)}`;
  const models = await connectMongo(url.toString());
  await migrate(models);
  return { container, url: url.toString(), models };
}

export function dbOf(models: RewardsModels): Db {
  const db = models.connection.db;
  if (db === undefined) {
    throw new Error('not connected to MongoDB');
  }
  return db;
}

/** Empties every collection, keeping the collections, their validator and indexes. */
export async function clearDatabase(models: RewardsModels): Promise<void> {
  for (const collection of await dbOf(models).collections()) {
    await collection.deleteMany({});
  }
}

export async function outboxTypes(models: RewardsModels): Promise<string[]> {
  const documents = await dbOf(models)
    .collection<{ messageType: string }>(MONGO_OUTBOX_COLLECTION)
    .find({})
    .sort({ createdAt: 1, position: 1 })
    .toArray();
  return documents.map((document) => document.messageType);
}

export function testConfig(env: Record<string, string>): RewardsConfig {
  return loadRewardsConfig({
    LOG_LEVEL: 'silent',
    REWARDS_RABBITMQ_URL: NO_BROKER_URL,
    REWARDS_REDIS_URL: 'redis://127.0.0.1:1',
    REWARDS_JWKS_URL: 'http://127.0.0.1:1/.well-known/jwks.json',
    OUTBOX_RELAY_INTERVAL_MS: '100',
    REDEMPTION_SWEEP_INTERVAL_MS: '100',
    ...env,
  });
}

export async function startApp(
  config: RewardsConfig,
  overrides: InfrastructureOverrides = {},
): Promise<INestApplication> {
  const app = await createRewardsApp(config, {
    logger: createLogger({ service: 'rewards', level: 'silent' }),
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
