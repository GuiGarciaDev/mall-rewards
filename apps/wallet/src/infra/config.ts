import { loadConfig } from '@mall/config';
import { z } from 'zod';

const port = z.coerce.number().int().min(1).max(65_535);
const positiveInteger = z.coerce.number().int().positive();

const HOUR_MS = 60 * 60 * 1000;

export const walletConfigSchema = z
  .object({
    WALLET_PORT: port.default(3003),
    WALLET_DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    WALLET_REDIS_URL: z.url({ protocol: /^rediss?$/ }),
    WALLET_RABBITMQ_URL: z.url({ protocol: /^amqps?$/ }),
    WALLET_JWKS_URL: z.url({ protocol: /^https?$/ }),
    // NFR-WA04, ADR 0018: how stale a balance can be after a cache write was lost.
    BALANCE_CACHE_TTL_MS: positiveInteger.default(60_000),
    // How long a message that keeps failing (the database away) is retried before its DLQ.
    WALLET_RETRY_WINDOW_MS: positiveInteger.default(HOUR_MS),
    OUTBOX_RELAY_INTERVAL_MS: positiveInteger.default(1_000),
    JWT_ISSUER: z.string().min(1).default('mall-rewards-identity'),
    JWT_AUDIENCE: z.string().min(1).default('mall-rewards'),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
  })
  .transform((env) => ({
    port: env.WALLET_PORT,
    databaseUrl: env.WALLET_DATABASE_URL,
    redisUrl: env.WALLET_REDIS_URL,
    rabbitmqUrl: env.WALLET_RABBITMQ_URL,
    balanceCacheTtlMs: env.BALANCE_CACHE_TTL_MS,
    retryWindowMs: env.WALLET_RETRY_WINDOW_MS,
    outboxRelayIntervalMs: env.OUTBOX_RELAY_INTERVAL_MS,
    logLevel: env.LOG_LEVEL,
    jwt: { jwksUrl: env.WALLET_JWKS_URL, issuer: env.JWT_ISSUER, audience: env.JWT_AUDIENCE },
  }));

export type WalletConfig = z.output<typeof walletConfigSchema>;

export function loadWalletConfig(env: Record<string, string | undefined> = process.env) {
  return loadConfig(walletConfigSchema, env);
}
