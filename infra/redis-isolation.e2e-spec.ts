import { outsideRateLimit } from '@mall/testing';
import { spawnSync } from 'node:child_process';
import { randomInt, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { generateCpf } from '../apps/identity/test/support';

const root = path.resolve(__dirname, '..');
const env = parseEnv(readFileSync(path.join(root, '.env'), 'utf8'));

function required(name: string): string {
  const value = env[name];
  if (value === undefined) {
    throw new Error(`${name} is missing from .env; run npm run setup`);
  }
  return value;
}

const INSTANCES = {
  'redis-identity': 'IDENTITY_REDIS_PASSWORD',
  'redis-gateway': 'GATEWAY_REDIS_PASSWORD',
} as const;
type Instance = keyof typeof INSTANCES;

function redisCli(instance: Instance, ...args: string[]): string {
  const result = spawnSync(
    'docker',
    [
      'compose',
      'exec',
      '-T',
      '-e',
      `REDISCLI_AUTH=${required(INSTANCES[instance])}`,
      instance,
      'redis-cli',
      ...args,
    ],
    { cwd: root, encoding: 'utf8', timeout: 60_000 },
  );
  if (result.status !== 0) {
    throw new Error(`redis-cli ${args[0] ?? ''} on ${instance} failed:\n${result.stderr}`);
  }
  return result.stdout.trim();
}

function config(instance: Instance, name: string): string {
  const [, value = ''] = redisCli(instance, 'CONFIG', 'GET', name).split('\n');
  return value;
}

function evictedKeys(instance: Instance): number {
  const line = redisCli(instance, 'INFO', 'stats')
    .split('\n')
    .find((entry) => entry.startsWith('evicted_keys:'));
  return Number(line?.split(':')[1]);
}

// 2,000 keys of 10 KiB per call, with the 60 s expiry of a real rate limit window.
const FLOOD = `
for i = 1, 2000 do
  redis.call('SET', 'gateway:rate-limit:flood:' .. ARGV[1] .. ':' .. i, string.rep('x', 10240), 'PX', 60000)
end
return redis.call('DBSIZE')`;

/** Writes rate limit keys until Redis starts evicting; a rejected write (OOM) fails the test. */
function floodGatewayRedisUntilItEvicts(evictedBefore: number): void {
  for (let round = 0; round < 20 && evictedKeys('redis-gateway') === evictedBefore; round += 1) {
    const reply = redisCli('redis-gateway', 'EVAL', FLOOD, '0', String(round));
    if (!/^\d+$/.test(reply)) {
      throw new Error(`the gateway Redis rejected the flood: ${reply}`);
    }
  }
}

const gateway = `https://127.0.0.1:${required('EDGE_HTTPS_PUBLISHED_PORT')}`;

async function post(route: string, body: object): Promise<{ status: number; body: unknown }> {
  const response = await outsideRateLimit(() =>
    fetch(`${gateway}${route}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );
  return { status: response.status, body: await response.json() };
}

function refreshTokenOf(response: { body: unknown }): string {
  return String((response.body as Record<string, unknown>)['refreshToken']);
}

describe('one Redis per service', () => {
  beforeAll(() => {
    redisCli('redis-gateway', 'FLUSHALL');
  });

  afterAll(() => {
    redisCli('redis-gateway', 'FLUSHALL');
  });

  it('NFR-G31: the gateway Redis is bounded and evicts by TTL; the identity Redis never evicts', () => {
    expect(config('redis-gateway', 'maxmemory-policy')).toBe('volatile-ttl');
    expect(Number(config('redis-gateway', 'maxmemory'))).toBeGreaterThan(0);
    expect(config('redis-identity', 'maxmemory-policy')).toBe('noeviction');
  });

  it('NFR-G31: filling the gateway Redis until it evicts leaves the sessions intact', async () => {
    const email = `redis-isolation-${randomUUID()}@example.com`;
    const password = 'redis-isolation-1';
    await post('/api/auth/register', {
      name: 'Redis Isolation',
      email,
      cpf: generateCpf(randomInt(1, 899_999_999)),
      password,
    });
    const session = await post('/api/auth/login', { email, password });
    const sessionKeys = Number(redisCli('redis-identity', 'DBSIZE'));
    const evictedBefore = evictedKeys('redis-gateway');

    floodGatewayRedisUntilItEvicts(evictedBefore);
    const refreshed = await post('/api/auth/refresh', { refreshToken: refreshTokenOf(session) });
    const another = await post('/api/auth/login', { email, password });

    expect(session.status).toBe(200);
    expect(evictedKeys('redis-gateway')).toBeGreaterThan(evictedBefore);
    expect(evictedKeys('redis-identity')).toBe(0);
    expect(refreshed.status).toBe(200);
    expect(another.status).toBe(200);
    expect(Number(redisCli('redis-identity', 'DBSIZE'))).toBeGreaterThanOrEqual(sessionKeys);
  });
});
