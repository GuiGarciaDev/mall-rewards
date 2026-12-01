import { loadConfig } from '@mall/config';
import { z } from 'zod';

const port = z.coerce.number().int().min(1).max(65_535);
const positiveInteger = z.coerce.number().int().positive();

export const identityConfigSchema = z
  .object({
    IDENTITY_PORT: port.default(3001),
    IDENTITY_DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    REDIS_URL: z.url({ protocol: /^rediss?$/ }),
    IDENTITY_JWT_PRIVATE_KEY_PATH: z.string().min(1),
    JWT_ISSUER: z.string().min(1).default('mall-rewards-identity'),
    JWT_AUDIENCE: z.string().min(1).default('mall-rewards'),
    ACCESS_TOKEN_TTL_SECONDS: positiveInteger.default(15 * 60),
    REFRESH_TOKEN_TTL_SECONDS: positiveInteger.default(7 * 24 * 60 * 60),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
  })
  .transform((env) => ({
    port: env.IDENTITY_PORT,
    databaseUrl: env.IDENTITY_DATABASE_URL,
    redisUrl: env.REDIS_URL,
    logLevel: env.LOG_LEVEL,
    jwt: {
      privateKeyPath: env.IDENTITY_JWT_PRIVATE_KEY_PATH,
      issuer: env.JWT_ISSUER,
      audience: env.JWT_AUDIENCE,
      accessTokenTtlSeconds: env.ACCESS_TOKEN_TTL_SECONDS,
    },
    refreshTokenTtlSeconds: env.REFRESH_TOKEN_TTL_SECONDS,
  }));

export type IdentityConfig = z.output<typeof identityConfigSchema>;

export function loadIdentityConfig(env: Record<string, string | undefined> = process.env) {
  return loadConfig(identityConfigSchema, env);
}
