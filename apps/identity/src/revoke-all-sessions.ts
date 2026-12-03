import { loadConfig } from '@mall/config';
import { Redis } from 'ioredis';
import { z } from 'zod';
import { RedisRefreshSessionStore } from './infra/redis/redis-refresh-session.store';

const configSchema = z.object({
  IDENTITY_REDIS_URL: z.url({ protocol: /^rediss?$/ }),
});

/** Ends every session of every user: part of the response to a leaked .env (see the runbook). */
async function revokeAllSessions(): Promise<void> {
  const config = loadConfig(configSchema);
  const redis = new Redis(config.IDENTITY_REDIS_URL);
  try {
    const revoked = await new RedisRefreshSessionStore(redis).revokeEverySession();
    process.stdout.write(`revoked ${String(revoked)} sessions\n`);
  } finally {
    redis.disconnect();
  }
}

revokeAllSessions().catch((error: unknown) => {
  process.stderr.write(`revoking the sessions failed: ${String(error)}\n`);
  process.exit(1);
});
