import { loadConfig } from '@mall/config';
import { z } from 'zod';
import { DEFAULT_SEFAZ_SETTINGS } from './sefaz/http-fake-sefaz.validator';

const port = z.coerce.number().int().min(1).max(65_535);
const positiveInteger = z.coerce.number().int().positive();

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

export const purchasesConfigSchema = z
  .object({
    PURCHASES_PORT: port.default(3002),
    PURCHASES_DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    PURCHASES_RABBITMQ_URL: z.url({ protocol: /^amqps?$/ }),
    PURCHASES_JWKS_URL: z.url({ protocol: /^https?$/ }),
    SEFAZ_URL: z.url({ protocol: /^https?$/ }).transform((url) => url.replace(/\/+$/, '')),
    SEFAZ_TIMEOUT_MS: positiveInteger.default(DEFAULT_SEFAZ_SETTINGS.timeoutMs),
    // NFR-PU06
    VALIDATION_RETRY_INTERVAL_MS: positiveInteger.default(15 * MINUTE_MS),
    VALIDATION_RETRY_WINDOW_MS: positiveInteger.default(48 * HOUR_MS),
    OUTBOX_RELAY_INTERVAL_MS: positiveInteger.default(1_000),
    JWT_ISSUER: z.string().min(1).default('mall-rewards-identity'),
    JWT_AUDIENCE: z.string().min(1).default('mall-rewards'),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
  })
  .transform((env) => ({
    port: env.PURCHASES_PORT,
    databaseUrl: env.PURCHASES_DATABASE_URL,
    rabbitmqUrl: env.PURCHASES_RABBITMQ_URL,
    outboxRelayIntervalMs: env.OUTBOX_RELAY_INTERVAL_MS,
    logLevel: env.LOG_LEVEL,
    jwt: { jwksUrl: env.PURCHASES_JWKS_URL, issuer: env.JWT_ISSUER, audience: env.JWT_AUDIENCE },
    sefaz: { baseUrl: env.SEFAZ_URL, timeoutMs: env.SEFAZ_TIMEOUT_MS },
    validation: {
      retryIntervalMs: env.VALIDATION_RETRY_INTERVAL_MS,
      retryWindowMs: env.VALIDATION_RETRY_WINDOW_MS,
    },
  }));

export type PurchasesConfig = z.output<typeof purchasesConfigSchema>;

export function loadPurchasesConfig(env: Record<string, string | undefined> = process.env) {
  return loadConfig(purchasesConfigSchema, env);
}
