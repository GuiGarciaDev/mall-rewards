import { loadConfig } from '@mall/config';
import { z } from 'zod';

const milliseconds = z.coerce.number().int().min(0);

export const fakeSefazConfigSchema = z
  .object({
    FAKE_SEFAZ_PORT: z.coerce.number().int().min(1).max(65_535).default(3100),
    FAKE_SEFAZ_LATENCY_MS: milliseconds.default(0),
    FAKE_SEFAZ_FAILURE_RATE: z.coerce.number().min(0).max(1).default(0),
    FAKE_SEFAZ_SLOW_MS: milliseconds.default(2_000),
    FAKE_SEFAZ_TIMEOUT_MS: milliseconds.default(30_000),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
  })
  .transform((env) => ({
    port: env.FAKE_SEFAZ_PORT,
    logLevel: env.LOG_LEVEL,
    behavior: {
      latencyMs: env.FAKE_SEFAZ_LATENCY_MS,
      failureRate: env.FAKE_SEFAZ_FAILURE_RATE,
      slowMs: env.FAKE_SEFAZ_SLOW_MS,
      timeoutMs: env.FAKE_SEFAZ_TIMEOUT_MS,
    },
  }));

export type FakeSefazConfig = z.output<typeof fakeSefazConfigSchema>;

export function loadFakeSefazConfig(env: Record<string, string | undefined> = process.env) {
  return loadConfig(fakeSefazConfigSchema, env);
}
