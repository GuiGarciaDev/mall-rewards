import { loadConfig } from '@mall/config';
import { z } from 'zod';
import type { ServiceName } from '../domain/routes';

const port = z.coerce.number().int().min(1).max(65_535);
const positiveInteger = z.coerce.number().int().positive();
const serviceUrl = z.url({ protocol: /^https?$/ }).transform((url) => url.replace(/\/+$/, ''));
// Compose passes unset optional variables as empty strings.
const optionalServiceUrl = z.preprocess(
  (value) => (value === '' ? undefined : value),
  serviceUrl.optional(),
);
const commaSeparated = z
  .string()
  .default('')
  .transform((value) =>
    value
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item !== ''),
  );
const origins = commaSeparated.pipe(
  z.array(z.url({ protocol: /^https?$/ }).refine((url) => new URL(url).origin === url)),
);
const trustedProxies = commaSeparated.pipe(
  z.array(z.union([z.ipv4(), z.ipv6(), z.cidrv4(), z.cidrv6()])),
);

const MINUTE_MS = 60_000;

export const gatewayConfigSchema = z
  .object({
    GATEWAY_PORT: port.default(3000),
    GATEWAY_REDIS_URL: z.url({ protocol: /^rediss?$/ }),
    GATEWAY_RABBITMQ_URL: z.url({ protocol: /^amqps?$/ }),
    IDENTITY_URL: serviceUrl,
    PURCHASES_URL: optionalServiceUrl,
    WALLET_URL: optionalServiceUrl,
    REWARDS_URL: optionalServiceUrl,
    GATEWAY_JWKS_URL: z.url({ protocol: /^https?$/ }).optional(),
    JWT_ISSUER: z.string().min(1).default('mall-rewards-identity'),
    JWT_AUDIENCE: z.string().min(1).default('mall-rewards'),
    ACCESS_TOKEN_TTL_SECONDS: positiveInteger.default(15 * 60),
    GATEWAY_UPSTREAM_TIMEOUT_MS: positiveInteger.default(5_000),
    GATEWAY_HOME_SECTION_TIMEOUT_MS: positiveInteger.default(2_000),
    GATEWAY_CIRCUIT_FAILURE_THRESHOLD: positiveInteger.default(5),
    GATEWAY_CIRCUIT_OPEN_MS: positiveInteger.default(30_000),
    GATEWAY_RATE_LIMIT_PER_MINUTE: positiveInteger.default(100),
    GATEWAY_LOGIN_RATE_LIMIT_PER_MINUTE: positiveInteger.default(10),
    GATEWAY_RATE_LIMIT_STORE_FAILURE_THRESHOLD: positiveInteger.default(3),
    GATEWAY_RATE_LIMIT_STORE_OPEN_MS: positiveInteger.default(5_000),
    GATEWAY_RATE_LIMIT_FALLBACK_MAX_ENTRIES: positiveInteger.default(100_000),
    GATEWAY_CORS_ORIGINS: origins,
    GATEWAY_TRUSTED_PROXIES: trustedProxies,
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
  })
  .transform((env) => {
    const upstreams: Partial<Record<ServiceName, string>> = { identity: env.IDENTITY_URL };
    if (env.PURCHASES_URL !== undefined) {
      upstreams.purchases = env.PURCHASES_URL;
    }
    if (env.WALLET_URL !== undefined) {
      upstreams.wallet = env.WALLET_URL;
    }
    if (env.REWARDS_URL !== undefined) {
      upstreams.rewards = env.REWARDS_URL;
    }
    return {
      port: env.GATEWAY_PORT,
      redisUrl: env.GATEWAY_REDIS_URL,
      rabbitmqUrl: env.GATEWAY_RABBITMQ_URL,
      logLevel: env.LOG_LEVEL,
      corsOrigins: env.GATEWAY_CORS_ORIGINS,
      trustedProxies: env.GATEWAY_TRUSTED_PROXIES,
      jwt: {
        jwksUrl: env.GATEWAY_JWKS_URL ?? `${env.IDENTITY_URL}/.well-known/jwks.json`,
        issuer: env.JWT_ISSUER,
        audience: env.JWT_AUDIENCE,
        // How long a revocation is kept: the lifetime of the last token it can apply to.
        accessTokenTtlMs: env.ACCESS_TOKEN_TTL_SECONDS * 1_000,
      },
      rateLimitStore: {
        circuitBreaker: {
          failureThreshold: env.GATEWAY_RATE_LIMIT_STORE_FAILURE_THRESHOLD,
          openDurationMs: env.GATEWAY_RATE_LIMIT_STORE_OPEN_MS,
        },
        fallback: {
          maxEntries: env.GATEWAY_RATE_LIMIT_FALLBACK_MAX_ENTRIES,
          sweepIntervalMs: MINUTE_MS,
        },
      },
      home: { sectionTimeoutMs: env.GATEWAY_HOME_SECTION_TIMEOUT_MS },
      forwarding: {
        upstreams,
        upstreamTimeoutMs: env.GATEWAY_UPSTREAM_TIMEOUT_MS,
        rateLimits: {
          perClient: { limit: env.GATEWAY_RATE_LIMIT_PER_MINUTE, windowMs: MINUTE_MS },
          login: { limit: env.GATEWAY_LOGIN_RATE_LIMIT_PER_MINUTE, windowMs: MINUTE_MS },
        },
        circuitBreaker: {
          failureThreshold: env.GATEWAY_CIRCUIT_FAILURE_THRESHOLD,
          openDurationMs: env.GATEWAY_CIRCUIT_OPEN_MS,
        },
      },
    };
  });

export type GatewayConfig = z.output<typeof gatewayConfigSchema>;

export function loadGatewayConfig(env: Record<string, string | undefined> = process.env) {
  return loadConfig(gatewayConfigSchema, env);
}
