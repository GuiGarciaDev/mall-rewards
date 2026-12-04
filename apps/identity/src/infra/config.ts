import { loadConfig } from '@mall/config';
import { z } from 'zod';
import { parseRetiredKeys } from './jwt/key-set';

const port = z.coerce.number().int().min(1).max(65_535);
const positiveInteger = z.coerce.number().int().positive();

// Base64 keeps the multi-line PEM on a single line of .env and of the container environment.
const base64Pem = z
  .base64()
  .transform((value) => Buffer.from(value, 'base64').toString('utf8'))
  .refine((pem) => /^-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(pem), {
    error: 'must be a base64-encoded PEM private key',
  });

const retiredPublicKeys = z
  .string()
  .default('')
  .transform((value, context) => {
    try {
      return parseRetiredKeys(value);
    } catch (error) {
      context.addIssue({
        code: 'custom',
        message: `must be base64 of a JWKS of retired keys: ${(error as Error).message}`,
      });
      return z.NEVER;
    }
  });

export const identityConfigSchema = z
  .object({
    IDENTITY_PORT: port.default(3001),
    IDENTITY_DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    IDENTITY_REDIS_URL: z.url({ protocol: /^rediss?$/ }),
    IDENTITY_RABBITMQ_URL: z.url({ protocol: /^amqps?$/ }),
    OUTBOX_RELAY_INTERVAL_MS: positiveInteger.default(1_000),
    IDENTITY_JWT_PRIVATE_KEY: base64Pem,
    IDENTITY_JWT_NEXT_PRIVATE_KEY: z.union([z.literal(''), base64Pem]).default(''),
    IDENTITY_JWT_RETIRED_PUBLIC_KEYS: retiredPublicKeys,
    JWT_ISSUER: z.string().min(1).default('mall-rewards-identity'),
    JWT_AUDIENCE: z.string().min(1).default('mall-rewards'),
    ACCESS_TOKEN_TTL_SECONDS: positiveInteger.default(15 * 60),
    REFRESH_TOKEN_TTL_SECONDS: positiveInteger.default(7 * 24 * 60 * 60),
    SESSION_MAX_LIFETIME_SECONDS: positiveInteger.default(30 * 24 * 60 * 60),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
  })
  .transform((env) => ({
    port: env.IDENTITY_PORT,
    databaseUrl: env.IDENTITY_DATABASE_URL,
    redisUrl: env.IDENTITY_REDIS_URL,
    rabbitmqUrl: env.IDENTITY_RABBITMQ_URL,
    outboxRelayIntervalMs: env.OUTBOX_RELAY_INTERVAL_MS,
    logLevel: env.LOG_LEVEL,
    jwt: {
      privateKeyPem: env.IDENTITY_JWT_PRIVATE_KEY,
      nextPrivateKeyPem:
        env.IDENTITY_JWT_NEXT_PRIVATE_KEY === '' ? null : env.IDENTITY_JWT_NEXT_PRIVATE_KEY,
      retiredKeys: env.IDENTITY_JWT_RETIRED_PUBLIC_KEYS,
      issuer: env.JWT_ISSUER,
      audience: env.JWT_AUDIENCE,
      accessTokenTtlSeconds: env.ACCESS_TOKEN_TTL_SECONDS,
    },
    session: {
      refreshTokenTtlMs: env.REFRESH_TOKEN_TTL_SECONDS * 1000,
      maxLifetimeMs: env.SESSION_MAX_LIFETIME_SECONDS * 1000,
    },
  }));

export type IdentityConfig = z.output<typeof identityConfigSchema>;

export function loadIdentityConfig(env: Record<string, string | undefined> = process.env) {
  return loadConfig(identityConfigSchema, env);
}
