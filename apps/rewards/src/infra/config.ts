import { loadConfig } from '@mall/config';
import { z } from 'zod';
import { DEFAULT_DEBIT_TIMEOUT_MS } from '../domain/redemption';

const port = z.coerce.number().int().min(1).max(65_535);
const positiveInteger = z.coerce.number().int().positive();

const HOUR_MS = 60 * 60 * 1000;

export const rewardsConfigSchema = z
  .object({
    REWARDS_PORT: port.default(3004),
    REWARDS_MONGO_URL: z.url({ protocol: /^mongodb(\+srv)?$/ }),
    REWARDS_REDIS_URL: z.url({ protocol: /^rediss?$/ }),
    REWARDS_RABBITMQ_URL: z.url({ protocol: /^amqps?$/ }),
    REWARDS_JWKS_URL: z.url({ protocol: /^https?$/ }),
    // FR-RW08: how long a redemption waits for the Wallet, and how often overdue ones are failed.
    REDEMPTION_TIMEOUT_MS: positiveInteger.default(DEFAULT_DEBIT_TIMEOUT_MS),
    REDEMPTION_SWEEP_INTERVAL_MS: positiveInteger.default(1_000),
    // NFR-RW04
    REDEMPTION_LOCK_TTL_MS: positiveInteger.default(10_000),
    REDEMPTION_LOCK_WAIT_MS: positiveInteger.default(5_000),
    // How long a message that keeps failing (the database away) is retried before its DLQ.
    REWARDS_RETRY_WINDOW_MS: positiveInteger.default(HOUR_MS),
    OUTBOX_RELAY_INTERVAL_MS: positiveInteger.default(1_000),
    JWT_ISSUER: z.string().min(1).default('mall-rewards-identity'),
    JWT_AUDIENCE: z.string().min(1).default('mall-rewards'),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
  })
  .transform((env) => ({
    port: env.REWARDS_PORT,
    mongoUrl: env.REWARDS_MONGO_URL,
    redisUrl: env.REWARDS_REDIS_URL,
    rabbitmqUrl: env.REWARDS_RABBITMQ_URL,
    redemption: {
      debitTimeoutMs: env.REDEMPTION_TIMEOUT_MS,
      sweepIntervalMs: env.REDEMPTION_SWEEP_INTERVAL_MS,
      lockTtlMs: env.REDEMPTION_LOCK_TTL_MS,
      lockWaitMs: env.REDEMPTION_LOCK_WAIT_MS,
    },
    retryWindowMs: env.REWARDS_RETRY_WINDOW_MS,
    outboxRelayIntervalMs: env.OUTBOX_RELAY_INTERVAL_MS,
    logLevel: env.LOG_LEVEL,
    jwt: { jwksUrl: env.REWARDS_JWKS_URL, issuer: env.JWT_ISSUER, audience: env.JWT_AUDIENCE },
  }));

export type RewardsConfig = z.output<typeof rewardsConfigSchema>;

export function loadRewardsConfig(env: Record<string, string | undefined> = process.env) {
  return loadConfig(rewardsConfigSchema, env);
}
