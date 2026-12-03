import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { configureHttpApp, setupOpenApi } from '@mall/http';
import { RandomIdGenerator, SystemClock } from '@mall/kernel';
import { createLogger, NestPinoLogger } from '@mall/logger';
import { Redis } from 'ioredis';
import type { IdentityConfig } from './config';
import { Argon2PasswordHasher } from './crypto/crypto-adapters';
import { mapIdentityError } from './http/error-mapper';
import { type IdentityInfrastructure, IdentityModule } from './identity.module';
import { retentionMs, SigningKeySet } from './jwt/key-set';
import { signingKeyFromPem } from './jwt/signing-key';
import { createPrismaClient } from './prisma/create-prisma-client';

export type InfrastructureOverrides = Partial<Omit<IdentityInfrastructure, 'config'>>;

export async function createIdentityApp(
  config: IdentityConfig,
  overrides: InfrastructureOverrides = {},
): Promise<INestApplication> {
  const ids = overrides.ids ?? new RandomIdGenerator();
  const logger = overrides.logger ?? createLogger({ service: 'identity', level: config.logLevel });
  const infrastructure: IdentityInfrastructure = {
    config,
    logger,
    ids,
    clock: overrides.clock ?? new SystemClock(),
    prisma: overrides.prisma ?? createPrismaClient(config.databaseUrl),
    redis: overrides.redis ?? new Redis(config.redisUrl, { lazyConnect: false }),
    signingKeys: overrides.signingKeys ?? (await signingKeysOf(config)),
    passwordHasher: overrides.passwordHasher ?? new Argon2PasswordHasher(),
  };

  const app = await NestFactory.create(IdentityModule.register(infrastructure), {
    logger: new NestPinoLogger(logger),
  });
  configureHttpApp(app, { logger, idGenerator: ids, errorMapper: mapIdentityError });
  setupOpenApi(app, {
    title: 'Mall Rewards — Identity',
    description: 'Customer registration, authentication, sessions and public keys.',
    version: '1.0.0',
  });
  return app;
}

async function signingKeysOf(config: IdentityConfig): Promise<SigningKeySet> {
  const { privateKeyPem, nextPrivateKeyPem, retiredKeys, accessTokenTtlSeconds } = config.jwt;
  return new SigningKeySet(
    await signingKeyFromPem(privateKeyPem),
    nextPrivateKeyPem === null ? null : await signingKeyFromPem(nextPrivateKeyPem),
    retiredKeys,
    retentionMs(accessTokenTtlSeconds),
  );
}
